//! One background task per device. Each task connects, reconnects after faults, turns incoming
//! data into channel values and performs output commands. Any lost connection disarms outputs.

use super::protocols::{self, FirmataMsg, Oes1};
use super::Cmd;
use crate::core::CoreRef;
use crate::util::{self, arr, s};
use anyhow::{anyhow, bail, Result};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::sync::mpsc;
use tokio_serial::SerialPortBuilderExt;

/// Shared helpers for a device task.
#[derive(Clone)]
struct Link {
    core: CoreRef,
    id: String,
    name: String,
    gen: u64,
    channels: Vec<Value>,
}

impl Link {
    fn alive(&self) -> bool {
        self.core.hw.alive(self.gen)
    }
    fn status(&self, state: &str, msg: impl Into<String>) {
        self.core.hw.set_status(&self.core, &self.id, state, &msg.into());
    }
    fn input(&self, channel: &str, value: Value) {
        self.core.hw.input(&self.core, &self.id, channel, value);
    }
    fn inputs(&self) -> impl Iterator<Item = &Value> {
        self.channels.iter().filter(|c| s(c, "direction") != "out")
    }
    fn outputs(&self) -> impl Iterator<Item = &Value> {
        self.channels.iter().filter(|c| s(c, "direction") == "out")
    }
    /// Channel for an address (falls back to the channel name).
    fn by_address(&self, address: &str) -> Option<&Value> {
        self.channels.iter().find(|c| s(c, "address") == address).or_else(|| self.channels.iter().find(|c| s(c, "name") == address))
    }
    /// A lost link makes every output safe until an operator arms again.
    async fn fault(&self, msg: &str) {
        self.status("lost", msg);
        let was = self.core.hw.inner.lock().armed;
        if was {
            self.core.hw.disarm_all(&self.core).await;
            self.core.note("warn", format!("{}: {msg} — outputs disarmed", self.name));
        }
    }
}

pub fn spawn(core: CoreRef, device: Value, settings: Value, gen: u64, rx: mpsc::UnboundedReceiver<Cmd>) {
    let link = Link { id: s(&device, "id").into(), name: s(&device, "name").into(), gen, channels: arr(&device, "channels").to_vec(), core };
    let transport = s(&device, "transport").to_string();
    let protocol = s(&device, "protocol").to_string();
    tokio::spawn(async move {
        let mut rx = rx;
        while link.alive() {
            link.status("connecting", "");
            let result = match transport.as_str() {
                "serial" if protocol == "firmata" => firmata(&link, &settings, &mut rx).await,
                "firmata" => firmata(&link, &settings, &mut rx).await,
                "serial" => serial(&link, &settings, &protocol, &mut rx).await,
                "mqtt" => mqtt(&link, &settings, &protocol, &mut rx).await,
                "osc" => osc(&link, &settings, &mut rx).await,
                "artnet" | "sacn" => dmx(&link, &settings, &transport, &mut rx).await,
                "modbus" => modbus(&link, &settings, &mut rx).await,
                "midi" => midi(&link, &settings, &mut rx).await,
                "hid" => hid(&link, &settings, &mut rx).await,
                "tcp" => tcp(&link, &settings, &protocol, &mut rx).await,
                "udp" => udp(&link, &settings, &mut rx).await,
                "expeyes" => expeyes(&link, &settings, &mut rx).await,
                "5dx" => theatre(&link, &settings, &mut rx).await,
                other => Err(anyhow!("unknown transport {other}")),
            };
            if !link.alive() {
                return;
            }
            match result {
                Ok(()) => return,
                Err(e) => link.fault(&format!("{e:#}")).await,
            }
            // Drain commands while disconnected, then retry.
            for _ in 0..20 {
                while rx.try_recv().is_ok() {}
                tokio::time::sleep(Duration::from_millis(100)).await;
                if !link.alive() {
                    return;
                }
            }
        }
    });
}

fn setting<'a>(st: &'a Value, key: &str, default: &'a str) -> String {
    st.get(key).map(|v| v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string())).filter(|v| !v.is_empty() && v != "null").unwrap_or_else(|| default.to_string())
}

// ---------------------------------------------------------------- OES1 session over lines

/// The OES1 handshake and watchdog, shared by USB serial and MQTT.
async fn oes1(link: &Link, lines_in: &mut mpsc::UnboundedReceiver<String>, out: &mpsc::UnboundedSender<String>, rx: &mut mpsc::UnboundedReceiver<Cmd>) -> Result<()> {
    let send = |l: String| out.send(l).map_err(|_| anyhow!("link closed"));
    // Identify the board's boot.
    let boot = {
        let mut boot = None;
        for _ in 0..6 {
            send("PROBE".into())?;
            let deadline = tokio::time::Instant::now() + Duration::from_millis(1000);
            while let Ok(Some(line)) = tokio::time::timeout_at(deadline, lines_in.recv()).await {
                if let Some(Oes1::Boot(id)) = protocols::parse_oes1(&line) {
                    boot = Some(id);
                    break;
                }
            }
            if boot.is_some() {
                break;
            }
        }
        boot.ok_or_else(|| anyhow!("no OpenExhibit firmware answered (check the sketch and baud rate)"))?
    };
    let token = protocols::session_token();
    send(format!("OPEN 1 {token} {boot}"))?;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
    let firmware = loop {
        match tokio::time::timeout_at(deadline, lines_in.recv()).await {
            Ok(Some(line)) => {
                if let Some(Oes1::Hello { token: t, firmware: fw, device, .. }) = protocols::parse_oes1(&line) {
                    if t == token {
                        break format!("{device} firmware {fw}");
                    }
                }
            }
            Ok(None) => bail!("link closed"),
            Err(_) => bail!("the board did not confirm the session"),
        }
    };
    link.status("connected", firmware);
    let mut seq = 0u32;
    let mut last_alive = tokio::time::Instant::now();
    let mut armed = false;
    let mut hb = tokio::time::interval(Duration::from_millis(400));
    if link.core.hw.inner.lock().armed {
        send(format!("ARM {token}"))?;
    }
    while link.alive() {
        tokio::select! {
            _ = hb.tick() => {
                send(format!("HB {token}"))?;
                if last_alive.elapsed() > Duration::from_millis(1500) {
                    bail!("the board stopped answering");
                }
            }
            line = lines_in.recv() => {
                let Some(line) = line else { bail!("link closed") };
                match protocols::parse_oes1(&line) {
                    Some(Oes1::Alive(t)) if t == token => last_alive = tokio::time::Instant::now(),
                    Some(Oes1::In { token: t, channel, value }) if t == token => { last_alive = tokio::time::Instant::now(); link.input(&channel, util::json_num(value)); }
                    Some(Oes1::Armed(t)) if t == token => { armed = true; link.status("armed", "outputs armed on the board"); }
                    Some(Oes1::Ack { .. }) => last_alive = tokio::time::Instant::now(),
                    Some(Oes1::Err { reason, .. }) => { armed = false; link.status("error", format!("board refused: {reason}")); }
                    Some(Oes1::Boot(_)) => bail!("the board restarted"),
                    _ => {}
                }
            }
            cmd = rx.recv() => match cmd {
                Some(Cmd::Out { channel, value, .. }) => {
                    if armed {
                        seq += 1;
                        send(format!("OUT {token} {seq} {channel} {}", value.round() as i64))?;
                    }
                }
                Some(Cmd::Arm) => send(format!("ARM {token}"))?,
                Some(Cmd::Disarm) => { armed = false; send("OFF".into())?; link.status("connected", "outputs off"); }
                None => { let _ = send("OFF".into()); return Ok(()); }
            }
        }
    }
    let _ = send("OFF".into());
    Ok(())
}

// ---------------------------------------------------------------- USB serial

async fn serial(link: &Link, st: &Value, protocol: &str, rx: &mut mpsc::UnboundedReceiver<Cmd>) -> Result<()> {
    let port = setting(st, "port", "");
    if port.is_empty() {
        link.status("idle", "choose the USB port in Hardware");
        // Wait for a configuration change.
        while link.alive() {
            tokio::time::sleep(Duration::from_millis(300)).await;
            while rx.try_recv().is_ok() {}
        }
        return Ok(());
    }
    let baud: u32 = setting(st, "baud", "115200").parse().unwrap_or(115_200);
    let stream = tokio_serial::new(&port, baud).timeout(Duration::from_millis(50)).open_native_async().map_err(|e| anyhow!("cannot open {port}: {e}"))?;
    let (reader, mut writer) = tokio::io::split(stream);
    let mut lines = BufReader::new(reader).lines();
    let (in_tx, mut in_rx) = mpsc::unbounded_channel::<String>();
    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<String>();
    let reader_task = tokio::spawn(async move {
        while let Ok(Some(line)) = lines.next_line().await {
            if in_tx.send(line).is_err() {
                break;
            }
        }
    });
    let writer_task = tokio::spawn(async move {
        while let Some(line) = out_rx.recv().await {
            if writer.write_all(format!("{line}\n").as_bytes()).await.is_err() {
                break;
            }
            let _ = writer.flush().await;
        }
    });
    let result = if protocol == "oes1" {
        oes1(link, &mut in_rx, &out_tx, rx).await
    } else {
        lines_protocol(link, &mut in_rx, &out_tx, rx, &port).await
    };
    reader_task.abort();
    writer_task.abort();
    result
}

/// "name value" lines (and CSV / JSON lines) in both directions.
async fn lines_protocol(link: &Link, lines_in: &mut mpsc::UnboundedReceiver<String>, out: &mpsc::UnboundedSender<String>, rx: &mut mpsc::UnboundedReceiver<Cmd>, label: &str) -> Result<()> {
    link.status("connected", label.to_string());
    let declared: Vec<String> = link.inputs().map(|c| s(c, "name").to_string()).collect();
    while link.alive() {
        tokio::select! {
            line = lines_in.recv() => {
                let Some(line) = line else { bail!("disconnected") };
                if let Some((ch, v)) = protocols::parse_line(&line) {
                    if declared.is_empty() || declared.contains(&ch) || link.by_address(&ch).is_some() {
                        link.input(&ch, v);
                    }
                }
            }
            cmd = rx.recv() => match cmd {
                Some(Cmd::Out { channel, address, value }) => { let _ = out.send(format!("{} {}", if address.is_empty() { channel } else { address }, util::display(&util::json_num(value)))); }
                Some(Cmd::Disarm) => for c in link.outputs() { let _ = out.send(format!("{} 0", s(c, "name"))); },
                Some(Cmd::Arm) => {}
                None => return Ok(()),
            }
        }
    }
    Ok(())
}

// ---------------------------------------------------------------- Firmata (StandardFirmata / ConfigurableFirmata)

async fn firmata(link: &Link, st: &Value, rx: &mut mpsc::UnboundedReceiver<Cmd>) -> Result<()> {
    let port = setting(st, "port", "");
    if port.is_empty() {
        link.status("idle", "choose the USB port in Hardware");
        while link.alive() {
            tokio::time::sleep(Duration::from_millis(300)).await;
            while rx.try_recv().is_ok() {}
        }
        return Ok(());
    }
    let baud: u32 = setting(st, "baud", "57600").parse().unwrap_or(57_600);
    let mut stream = tokio_serial::new(&port, baud).open_native_async().map_err(|e| anyhow!("cannot open {port}: {e}"))?;
    // Boards reset when the port opens.
    tokio::time::sleep(Duration::from_millis(1800)).await;
    let pin = |a: &str, prefix: &str| a.strip_prefix(prefix).and_then(|n| n.parse::<u8>().ok());
    let mut setup = vec![protocols::FIRMATA_VERSION];
    let mut digital_inputs: Vec<(u8, String)> = Vec::new();
    for c in link.inputs() {
        let a = s(c, "address").to_uppercase();
        if let Some(n) = pin(&a, "A") {
            setup.extend([protocols::FIRMATA_REPORT_ANALOG | n, 1]);
        } else if let Some(n) = pin(&a, "D") {
            setup.extend(protocols::firmata_pin_mode(n, 0x0B)); // input with pull-up
            setup.extend([protocols::FIRMATA_REPORT_DIGITAL | (n / 8), 1]);
            digital_inputs.push((n, s(c, "name").to_string()));
        }
    }
    for c in link.outputs() {
        let a = s(c, "address").to_uppercase();
        if let Some(n) = pin(&a, "D") {
            setup.extend(protocols::firmata_pin_mode(n, 1));
        } else if let Some(n) = pin(&a, "PWM") {
            setup.extend(protocols::firmata_pin_mode(n, 3));
        } else if let Some(n) = pin(&a, "SERVO") {
            setup.extend(protocols::firmata_pin_mode(n, 4));
        }
    }
    stream.write_all(&setup).await?;
    link.status("connected", format!("Firmata on {port}"));
    let mut parser = protocols::FirmataParser::default();
    let mut buf = [0u8; 256];
    let mut last_digital: HashMap<u8, bool> = HashMap::new();
    let mut last_seen = tokio::time::Instant::now();
    // Analog inputs report continuously, so silence means the board is gone.
    let has_analog = link.inputs().any(|c| s(c, "address").to_uppercase().starts_with('A'));
    while link.alive() {
        tokio::select! {
            n = stream.read(&mut buf) => {
                let n = n?;
                if n == 0 { bail!("disconnected"); }
                last_seen = tokio::time::Instant::now();
                for &b in &buf[..n] {
                    match parser.push(b) {
                        Some(FirmataMsg::Analog { pin, value }) => {
                            if let Some(c) = link.by_address(&format!("A{pin}")) { link.input(s(c, "name"), json!(value)); }
                        }
                        Some(FirmataMsg::Digital { port, mask }) => {
                            for (n, name) in &digital_inputs {
                                if n / 8 == port {
                                    let high = mask & (1 << (n % 8)) != 0;
                                    if last_digital.insert(*n, high) != Some(high) {
                                        // Pull-up: pressed (to ground) reads low.
                                        link.input(name, json!(if high { 0 } else { 1 }));
                                    }
                                }
                            }
                        }
                        _ => {}
                    }
                }
            }
            _ = tokio::time::sleep(Duration::from_secs(3)) => {
                if has_analog && last_seen.elapsed() > Duration::from_secs(10) { bail!("no data from the board"); }
            }
            cmd = rx.recv() => {
                let bytes = match cmd {
                    Some(Cmd::Out { address, value, .. }) => {
                        let a = address.to_uppercase();
                        if let Some(n) = pin(&a, "D") { protocols::firmata_digital_write(n, value >= 0.5) }
                        else if let Some(n) = pin(&a, "PWM") { protocols::firmata_analog_write(n, value.clamp(0.0, 255.0) as u16) }
                        else if let Some(n) = pin(&a, "SERVO") { protocols::firmata_analog_write(n, value.clamp(0.0, 180.0) as u16) }
                        else { continue }
                    }
                    Some(Cmd::Disarm) => {
                        let mut off = Vec::new();
                        for c in link.outputs() {
                            let a = s(c, "address").to_uppercase();
                            if let Some(n) = pin(&a, "D") { off.extend(protocols::firmata_digital_write(n, false)); }
                            if let Some(n) = pin(&a, "PWM") { off.extend(protocols::firmata_analog_write(n, 0)); }
                        }
                        off
                    }
                    Some(Cmd::Arm) => continue,
                    None => return Ok(()),
                };
                stream.write_all(&bytes).await?;
            }
        }
    }
    Ok(())
}

// ---------------------------------------------------------------- MQTT (ESP32 and network devices)

async fn mqtt(link: &Link, st: &Value, protocol: &str, rx: &mut mpsc::UnboundedReceiver<Cmd>) -> Result<()> {
    use rumqttc::{AsyncClient, Event, MqttOptions, Packet, QoS};
    let host = setting(st, "host", "127.0.0.1");
    let port: u16 = setting(st, "port", "1883").parse().unwrap_or(1883);
    let mut opts = MqttOptions::new(format!("openexhibit-{}", util::random_id(6)), host.clone(), port);
    opts.set_keep_alive(Duration::from_secs(5));
    let user = setting(st, "user", "");
    if !user.is_empty() {
        let password = std::env::var("OES_MQTT_PASSWORD").unwrap_or_else(|_| setting(st, "password", ""));
        opts.set_credentials(user, password);
    }
    let (client, mut events) = AsyncClient::new(opts, 64);
    let device_id = setting(st, "device", &link.name.to_lowercase().replace(' ', "-"));
    let prefix = setting(st, "prefix", "exhibit");
    let topic_of = |c: &Value| if s(c, "address").is_empty() { format!("{prefix}/{}", s(c, "name")) } else { s(c, "address").to_string() };
    if protocol == "oes1" {
        client.subscribe(format!("oes/{device_id}/up"), QoS::AtMostOnce).await?;
    } else {
        for c in link.inputs() {
            client.subscribe(topic_of(c), QoS::AtMostOnce).await?;
        }
    }
    let (in_tx, mut in_rx) = mpsc::unbounded_channel::<String>();
    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<String>();
    let topics: HashMap<String, String> = link.inputs().map(|c| (topic_of(c), s(c, "name").to_string())).collect();
    let l2 = link.clone();
    let poller = tokio::spawn(async move {
        loop {
            match events.poll().await {
                Ok(Event::Incoming(Packet::Publish(p))) => {
                    let text = String::from_utf8_lossy(&p.payload).trim().to_string();
                    if let Some(name) = topics.get(&p.topic) {
                        let v = text.parse::<f64>().map(util::json_num).unwrap_or(Value::String(text));
                        l2.input(name, v);
                    } else if in_tx.send(text).is_err() {
                        return;
                    }
                }
                Ok(Event::Incoming(Packet::ConnAck(_))) => l2.status("connected", format!("broker {}", "connected")),
                Ok(_) => {}
                Err(e) => {
                    l2.status("lost", format!("broker: {e}"));
                    return;
                }
            }
        }
    });
    let c2 = client.clone();
    let down = format!("oes/{device_id}/down");
    let publisher = tokio::spawn(async move {
        while let Some(line) = out_rx.recv().await {
            if c2.publish(down.clone(), QoS::AtMostOnce, false, line.into_bytes()).await.is_err() {
                return;
            }
        }
    });
    let result = if protocol == "oes1" {
        oes1(link, &mut in_rx, &out_tx, rx).await
    } else {
        link.status("connected", format!("broker {host}:{port}"));
        let outs: HashMap<String, String> = link.outputs().map(|c| (s(c, "name").to_string(), topic_of(c))).collect();
        loop {
            if poller.is_finished() {
                break Err(anyhow!("broker connection lost"));
            }
            tokio::select! {
                cmd = rx.recv() => match cmd {
                    Some(Cmd::Out { channel, value, .. }) => if let Some(t) = outs.get(&channel) { client.publish(t.clone(), QoS::AtMostOnce, false, util::display(&util::json_num(value))).await?; },
                    Some(Cmd::Disarm) => for t in outs.values() { client.publish(t.clone(), QoS::AtMostOnce, false, "0").await?; },
                    Some(Cmd::Arm) => {}
                    None => break Ok(()),
                },
                _ = tokio::time::sleep(Duration::from_millis(500)) => if !link.alive() { break Ok(()) },
            }
        }
    };
    poller.abort();
    publisher.abort();
    result
}

// ---------------------------------------------------------------- OSC

async fn osc(link: &Link, st: &Value, rx: &mut mpsc::UnboundedReceiver<Cmd>) -> Result<()> {
    use rosc::{OscMessage, OscPacket, OscType};
    let listen: u16 = setting(st, "listen", "9000").parse().unwrap_or(9000);
    let target = format!("{}:{}", setting(st, "host", "127.0.0.1"), setting(st, "port", "9001"));
    let sock = tokio::net::UdpSocket::bind(("0.0.0.0", listen)).await.map_err(|e| anyhow!("cannot listen on UDP {listen}: {e}"))?;
    link.status("connected", format!("listening on {listen}, sending to {target}"));
    let mut buf = vec![0u8; 8192];
    fn walk(link: &Link, p: OscPacket) {
        match p {
            OscPacket::Message(m) => {
                let v = match m.args.first() {
                    Some(OscType::Float(x)) => util::json_num(*x as f64),
                    Some(OscType::Double(x)) => util::json_num(*x),
                    Some(OscType::Int(x)) => json!(x),
                    Some(OscType::Long(x)) => json!(x),
                    Some(OscType::Bool(b)) => json!(if *b { 1 } else { 0 }),
                    Some(OscType::String(t)) => json!(t),
                    _ => json!(1),
                };
                let name = link.by_address(&m.addr).map(|c| s(c, "name").to_string()).unwrap_or_else(|| m.addr.trim_start_matches('/').replace('/', "_"));
                link.input(&name, v);
            }
            OscPacket::Bundle(b) => b.content.into_iter().for_each(|p| walk(link, p)),
        }
    }
    while link.alive() {
        tokio::select! {
            r = sock.recv_from(&mut buf) => {
                let (n, _) = r?;
                if let Ok((_, packet)) = rosc::decoder::decode_udp(&buf[..n]) { walk(link, packet); }
            }
            cmd = rx.recv() => match cmd {
                Some(Cmd::Out { channel, address, value }) => {
                    let addr = if address.is_empty() { format!("/{channel}") } else { address };
                    let msg = rosc::encoder::encode(&OscPacket::Message(OscMessage { addr, args: vec![OscType::Float(value as f32)] }))?;
                    sock.send_to(&msg, &target).await?;
                }
                Some(Cmd::Disarm) => for c in link.outputs() {
                    let addr = if s(c, "address").is_empty() { format!("/{}", s(c, "name")) } else { s(c, "address").to_string() };
                    let msg = rosc::encoder::encode(&OscPacket::Message(OscMessage { addr, args: vec![OscType::Float(0.0)] }))?;
                    let _ = sock.send_to(&msg, &target).await;
                },
                Some(Cmd::Arm) => {}
                None => return Ok(()),
            }
        }
    }
    Ok(())
}

// ---------------------------------------------------------------- Art-Net and sACN lighting

async fn dmx(link: &Link, st: &Value, transport: &str, rx: &mut mpsc::UnboundedReceiver<Cmd>) -> Result<()> {
    let artnet = transport == "artnet";
    let universe: u16 = setting(st, "universe", if artnet { "0" } else { "1" }).parse().unwrap_or(0);
    let port: u16 = setting(st, "port", if artnet { "6454" } else { "5568" }).parse().unwrap_or(6454);
    let host = setting(st, "host", "");
    let listen = link.inputs().count() > 0;
    let sock = tokio::net::UdpSocket::bind(("0.0.0.0", if listen { port } else { 0 })).await.map_err(|e| anyhow!("cannot open UDP port {port}: {e}"))?;
    sock.set_broadcast(true)?;
    if listen && !artnet {
        let _ = sock.join_multicast_v4(protocols::sacn_multicast(universe), std::net::Ipv4Addr::UNSPECIFIED);
    }
    let target = if host.is_empty() { if artnet { format!("255.255.255.255:{port}") } else { format!("{}:{port}", protocols::sacn_multicast(universe)) } } else { format!("{host}:{port}") };
    link.status("connected", format!("universe {universe} → {target}"));
    let mut data = [0u8; 512];
    let mut seq: u8 = 0;
    let cid: [u8; 16] = { let mut c = [0u8; 16]; let id = link.id.as_bytes(); c[..id.len().min(16)].copy_from_slice(&id[..id.len().min(16)]); c };
    let mut last_in: HashMap<usize, u8> = HashMap::new();
    let mut keepalive = tokio::time::interval(Duration::from_millis(900));
    let mut buf = vec![0u8; 1024];
    let send = |data: &[u8; 512], seq: u8| if artnet { protocols::artnet_dmx(universe, seq, data) } else { protocols::sacn_packet(universe, seq, &cid, "OpenExhibit", data) };
    while link.alive() {
        tokio::select! {
            _ = keepalive.tick() => if link.outputs().count() > 0 { seq = seq.wrapping_add(1); sock.send_to(&send(&data, seq), &target).await?; },
            r = sock.recv_from(&mut buf), if listen => {
                let (n, _) = r?;
                let parsed = if artnet { protocols::parse_artnet(&buf[..n]) } else { protocols::parse_sacn(&buf[..n]) };
                if let Some((u, levels)) = parsed {
                    if u == universe {
                        for c in link.inputs() {
                            let slot: usize = s(c, "address").parse().unwrap_or(0);
                            if slot >= 1 && slot <= levels.len() && last_in.insert(slot, levels[slot - 1]) != Some(levels[slot - 1]) {
                                link.input(s(c, "name"), json!(levels[slot - 1]));
                            }
                        }
                    }
                }
            }
            cmd = rx.recv() => {
                match cmd {
                    Some(Cmd::Out { address, value, .. }) => {
                        let slot: usize = address.parse().unwrap_or(0);
                        if (1..=512).contains(&slot) { data[slot - 1] = value.clamp(0.0, 255.0) as u8; } else { continue }
                    }
                    Some(Cmd::Disarm) => data = [0u8; 512],
                    Some(Cmd::Arm) => continue,
                    None => { data = [0u8; 512]; let _ = sock.send_to(&send(&data, seq.wrapping_add(1)), &target).await; return Ok(()); }
                }
                seq = seq.wrapping_add(1);
                sock.send_to(&send(&data, seq), &target).await?;
            }
        }
    }
    Ok(())
}

// ---------------------------------------------------------------- Modbus TCP / RTU

async fn modbus(link: &Link, st: &Value, rx: &mut mpsc::UnboundedReceiver<Cmd>) -> Result<()> {
    use tokio_modbus::prelude::*;
    let unit: u8 = setting(st, "unit", "1").parse().unwrap_or(1);
    let interval: u64 = setting(st, "interval", "200").parse().unwrap_or(200).max(20);
    let port = setting(st, "port", "");
    let mut ctx = if port.starts_with('/') || port.to_uppercase().starts_with("COM") {
        let baud: u32 = setting(st, "baud", "9600").parse().unwrap_or(9600);
        let serial = tokio_serial::new(&port, baud).open_native_async()?;
        rtu::attach_slave(serial, Slave(unit))
    } else {
        let addr = format!("{}:{}", setting(st, "host", "127.0.0.1"), if port.is_empty() { "502".to_string() } else { port.clone() });
        tcp::connect_slave(addr.parse().map_err(|_| anyhow!("bad address {addr}"))?, Slave(unit)).await?
    };
    link.status("connected", "Modbus");
    let parse = |a: &str| -> Option<(String, u16)> { let (k, n) = a.split_once(':')?; Some((k.to_lowercase(), n.parse().ok()?)) };
    let mut last: HashMap<String, f64> = HashMap::new();
    let mut tick = tokio::time::interval(Duration::from_millis(interval));
    while link.alive() {
        tokio::select! {
            _ = tick.tick() => {
                for c in link.inputs() {
                    let Some((kind, addr)) = parse(s(c, "address")) else { continue };
                    let v: f64 = match kind.as_str() {
                        "hr" => ctx.read_holding_registers(addr, 1).await?.map_err(|e| anyhow!("{e:?}"))?[0] as f64,
                        "ir" => ctx.read_input_registers(addr, 1).await?.map_err(|e| anyhow!("{e:?}"))?[0] as f64,
                        "coil" => ctx.read_coils(addr, 1).await?.map_err(|e| anyhow!("{e:?}"))?[0] as u8 as f64,
                        "di" => ctx.read_discrete_inputs(addr, 1).await?.map_err(|e| anyhow!("{e:?}"))?[0] as u8 as f64,
                        _ => continue,
                    };
                    let name = s(c, "name").to_string();
                    if last.insert(name.clone(), v) != Some(v) { link.input(&name, util::json_num(v)); }
                }
            }
            cmd = rx.recv() => match cmd {
                Some(Cmd::Out { address, value, .. }) => match parse(&address) {
                    Some((k, a)) if k == "hr" => { ctx.write_single_register(a, value.clamp(0.0, 65535.0) as u16).await?.map_err(|e| anyhow!("{e:?}"))?; }
                    Some((k, a)) if k == "coil" => { ctx.write_single_coil(a, value >= 0.5).await?.map_err(|e| anyhow!("{e:?}"))?; }
                    _ => {}
                },
                Some(Cmd::Disarm) => for c in link.outputs() {
                    if let Some((k, a)) = parse(s(c, "address")) {
                        let _ = if k == "coil" { ctx.write_single_coil(a, false).await.map(|_| ()) } else { ctx.write_single_register(a, 0).await.map(|_| ()) };
                    }
                },
                Some(Cmd::Arm) => {}
                None => return Ok(()),
            }
        }
    }
    Ok(())
}

// ---------------------------------------------------------------- MIDI

async fn midi(link: &Link, st: &Value, rx: &mut mpsc::UnboundedReceiver<Cmd>) -> Result<()> {
    let want = setting(st, "port", "").to_lowercase();
    let (tx_in, mut rx_in) = mpsc::unbounded_channel::<Vec<u8>>();
    let input = midir::MidiInput::new("openexhibit")?;
    let port = input.ports().into_iter().find(|p| input.port_name(p).map(|n| n.to_lowercase().contains(&want)).unwrap_or(false)).ok_or_else(|| anyhow!("no MIDI input matching '{want}'"))?;
    let name = input.port_name(&port).unwrap_or_default();
    let _conn = input.connect(&port, "openexhibit-in", move |_, msg, _| { let _ = tx_in.send(msg.to_vec()); }, ()).map_err(|e| anyhow!("{e}"))?;
    let output = midir::MidiOutput::new("openexhibit-out").ok();
    let mut out_conn = output.and_then(|o| {
        let p = o.ports().into_iter().find(|p| o.port_name(p).map(|n| n.to_lowercase().contains(&want)).unwrap_or(false))?;
        o.connect(&p, "openexhibit-out").ok()
    });
    link.status("connected", name);
    let parse = |a: &str| -> Option<(String, u8, u8)> {
        let (kind, rest) = a.split_once(':')?;
        let (num, ch) = rest.split_once('@').map(|(n, c)| (n, c.parse().unwrap_or(0))).unwrap_or((rest, 0));
        Some((kind.to_lowercase(), num.parse().ok()?, ch))
    };
    while link.alive() {
        tokio::select! {
            m = rx_in.recv() => {
                let Some(m) = m else { bail!("MIDI device gone") };
                if m.len() < 3 { continue }
                let (status, ch, d1, d2) = (m[0] & 0xF0, m[0] & 0x0F, m[1], m[2]);
                let (kind, value) = match status { 0xB0 => ("cc", d2), 0x90 => ("note", d2), 0x80 => ("note", 0), _ => continue };
                for c in link.inputs() {
                    if let Some((k, n, cch)) = parse(s(c, "address")) {
                        if k == kind && n == d1 && (cch == 0 || cch == ch + 1) { link.input(s(c, "name"), json!(value)); }
                    }
                }
            }
            cmd = rx.recv() => match cmd {
                Some(Cmd::Out { address, value, .. }) => if let (Some(conn), Some((k, n, ch))) = (out_conn.as_mut(), parse(&address)) {
                    let ch = ch.saturating_sub(1) & 0x0F;
                    let v = value.clamp(0.0, 127.0) as u8;
                    let _ = if k == "note" { conn.send(&[if v > 0 { 0x90 } else { 0x80 } | ch, n, v]) } else { conn.send(&[0xB0 | ch, n, v]) };
                },
                Some(_) => {}
                None => return Ok(()),
            },
            _ = tokio::time::sleep(Duration::from_millis(500)) => {}
        }
    }
    Ok(())
}

// ---------------------------------------------------------------- USB HID (game controllers, custom boards)

async fn hid(link: &Link, st: &Value, rx: &mut mpsc::UnboundedReceiver<Cmd>) -> Result<()> {
    let vid = u16::from_str_radix(setting(st, "vid", "0").trim_start_matches("0x"), 16).unwrap_or(0);
    let pid = u16::from_str_radix(setting(st, "pid", "0").trim_start_matches("0x"), 16).unwrap_or(0);
    let fields: Vec<(String, String)> = link.inputs().map(|c| (s(c, "name").to_string(), s(c, "address").to_string())).collect();
    let (tx, mut reports) = mpsc::unbounded_channel::<Vec<u8>>();
    let alive = { let l = link.clone(); move || l.alive() };
    let reader = tokio::task::spawn_blocking(move || -> Result<()> {
        let api = hidapi::HidApi::new()?;
        let dev = api.open(vid, pid).map_err(|e| anyhow!("cannot open HID {vid:04x}:{pid:04x}: {e}"))?;
        let mut buf = [0u8; 256];
        while alive() {
            let n = dev.read_timeout(&mut buf, 100)?;
            if n > 0 && tx.send(buf[..n].to_vec()).is_err() {
                break;
            }
        }
        Ok(())
    });
    link.status("connected", format!("HID {vid:04x}:{pid:04x}"));
    let mut last: HashMap<String, f64> = HashMap::new();
    loop {
        tokio::select! {
            r = reports.recv() => {
                let Some(r) = r else { break };
                for (name, spec) in &fields {
                    if let Some(v) = protocols::read_field(&r, spec) {
                        if last.insert(name.clone(), v) != Some(v) { link.input(name, util::json_num(v)); }
                    }
                }
            }
            cmd = rx.recv() => if cmd.is_none() { break },
        }
        if !link.alive() {
            break;
        }
    }
    match reader.await {
        Ok(Err(e)) => Err(e),
        _ => Ok(()),
    }
}

// ---------------------------------------------------------------- TCP and UDP text

async fn tcp(link: &Link, st: &Value, _protocol: &str, rx: &mut mpsc::UnboundedReceiver<Cmd>) -> Result<()> {
    let addr = format!("{}:{}", setting(st, "host", "127.0.0.1"), setting(st, "port", "7000"));
    let stream = tokio::time::timeout(Duration::from_secs(4), tokio::net::TcpStream::connect(&addr)).await.map_err(|_| anyhow!("{addr} does not answer"))??;
    let (r, mut w) = stream.into_split();
    let mut lines = BufReader::new(r).lines();
    let (in_tx, mut in_rx) = mpsc::unbounded_channel();
    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<String>();
    let a = tokio::spawn(async move { while let Ok(Some(l)) = lines.next_line().await { if in_tx.send(l).is_err() { break; } } });
    let b = tokio::spawn(async move { while let Some(l) = out_rx.recv().await { if w.write_all(format!("{l}\n").as_bytes()).await.is_err() { break; } } });
    let r = lines_protocol(link, &mut in_rx, &out_tx, rx, &addr).await;
    a.abort();
    b.abort();
    r
}

async fn udp(link: &Link, st: &Value, rx: &mut mpsc::UnboundedReceiver<Cmd>) -> Result<()> {
    let listen: u16 = setting(st, "listen", "7001").parse().unwrap_or(7001);
    let target = format!("{}:{}", setting(st, "host", "127.0.0.1"), setting(st, "port", "7002"));
    let sock = tokio::net::UdpSocket::bind(("0.0.0.0", listen)).await?;
    link.status("connected", format!("UDP {listen}"));
    let mut buf = vec![0u8; 4096];
    while link.alive() {
        tokio::select! {
            r = sock.recv_from(&mut buf) => {
                let (n, _) = r?;
                for line in String::from_utf8_lossy(&buf[..n]).lines() {
                    if let Some((ch, v)) = protocols::parse_line(line) { link.input(&ch, v); }
                }
            }
            cmd = rx.recv() => match cmd {
                Some(Cmd::Out { channel, address, value }) => { let _ = sock.send_to(format!("{} {}\n", if address.is_empty() { channel } else { address }, util::display(&util::json_num(value))).as_bytes(), &target).await; }
                Some(Cmd::Disarm) => for c in link.outputs() { let _ = sock.send_to(format!("{} 0\n", s(c, "name")).as_bytes(), &target).await; },
                Some(Cmd::Arm) => {}
                None => return Ok(()),
            }
        }
    }
    Ok(())
}

// ---------------------------------------------------------------- ExpEYES-17 / SEELab3

/// An ExpEYES as exhibit channels: inputs are read every `interval` ms, outputs set as they change.
async fn expeyes(link: &Link, st: &Value, rx: &mut mpsc::UnboundedReceiver<Cmd>) -> Result<()> {
    let port = setting(st, "port", "");
    if port.is_empty() {
        link.status("idle", "choose the ExpEYES port in Hardware (or “sim”)");
        while link.alive() {
            tokio::time::sleep(Duration::from_millis(300)).await;
            while rx.try_recv().is_ok() {}
        }
        return Ok(());
    }
    let every = setting(st, "interval", "200").parse::<u64>().unwrap_or(200).max(20);
    let reads: Vec<(String, String)> = link.inputs().map(|c| {
        let name = s(c, "name").to_string();
        let addr = s(c, "address");
        (name.clone(), if addr.is_empty() { name } else { addr.to_string() })
    }).collect();
    let p = port.clone();
    let version = tokio::task::spawn_blocking(move || crate::expeyes::with(&p, |e| Ok(e.version.clone()))).await.map_err(|e| anyhow!("{e}"))??;
    link.status("connected", format!("ExpEYES {version} on {port}"));
    let mut tick = tokio::time::interval(Duration::from_millis(every));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    while link.alive() {
        tokio::select! {
            _ = tick.tick() => {
                if reads.is_empty() { continue; }
                let (p, r) = (port.clone(), reads.clone());
                let values = tokio::task::spawn_blocking(move || crate::expeyes::with(&p, |e| r.iter().map(|(n, a)| e.reading(a).map(|v| (n.clone(), v))).collect::<anyhow::Result<Vec<_>>>())).await.map_err(|e| anyhow!("{e}"))??;
                for (name, v) in values {
                    if v.is_finite() {
                        link.input(&name, util::json_num(v));
                    }
                }
            }
            cmd = rx.recv() => match cmd {
                Some(Cmd::Out { channel, address, value }) => {
                    let what = if address.is_empty() { channel } else { address };
                    let p = port.clone();
                    tokio::task::spawn_blocking(move || crate::expeyes::with(&p, |e| e.output(&what, value))).await.map_err(|e| anyhow!("{e}"))??;
                }
                Some(Cmd::Disarm) => {
                    let p = port.clone();
                    let _ = tokio::task::spawn_blocking(move || crate::expeyes::with(&p, |e| { e.reset(); Ok(()) })).await;
                }
                Some(Cmd::Arm) => {}
                None => return Ok(()),
            }
        }
    }
    Ok(())
}

// ---------------------------------------------------------------- 5Dx theatre (Control Server)

/// A 4D theatre's Control Server: outputs are commands (play takes the programme's code), inputs the show's state,
/// read every `poll` ms. Disarming stops a running show (the seats go back to rest) unless `stopOnDisarm` is false.
async fn theatre(link: &Link, st: &Value, rx: &mut mpsc::UnboundedReceiver<Cmd>) -> Result<()> {
    let url = setting(st, "url", "");
    if url.is_empty() {
        link.status("idle", "enter the address of the 5Dx Control Server in Hardware");
        while link.alive() {
            tokio::time::sleep(Duration::from_millis(300)).await;
            while rx.try_recv().is_ok() {}
        }
        return Ok(());
    }
    let password = crate::data::with_secrets(&link.core, &setting(st, "password", ""));
    let mut t = crate::fivedx::Theatre::new(&url, &setting(st, "user", "operator"), &password);
    let health = t.health().await?;
    t.state().await?; // signs in: a wrong password shows at once
    link.status("connected", format!("{} {} at {}", health.get("product").and_then(Value::as_str).unwrap_or("5Dx Control Server"), health.get("version").and_then(Value::as_str).unwrap_or(""), t.base()));
    let every = setting(st, "poll", "500").parse::<u64>().unwrap_or(500).clamp(100, 10_000);
    let stop_on_disarm = setting(st, "stopOnDisarm", "true") != "false";
    let mut last: HashMap<&'static str, Value> = HashMap::new();
    let mut tick = tokio::time::interval(Duration::from_millis(every));
    let mut n: u64 = 0;
    let mut showing = false;
    while link.alive() {
        tokio::select! {
            _ = tick.tick() => {
                let state = t.state().await?;
                // The device list every few seconds only.
                let devices = if n % (5000 / every).max(1) == 0 { t.devices().await.ok() } else { None };
                n += 1;
                for (addr, v) in crate::fivedx::readings(&state, devices.as_ref()) {
                    if addr == "state" {
                        showing = matches!(v.as_str(), Some("PLAYING" | "PAUSED" | "PREPARING"));
                    }
                    if last.get(addr) != Some(&v) && link.by_address(addr).is_some() {
                        last.insert(addr, v.clone());
                        link.input(addr, v);
                    }
                }
            }
            cmd = rx.recv() => match cmd {
                Some(Cmd::Out { channel, address, value }) => {
                    let what = if address.is_empty() { channel.rsplit(['-', '.', '_']).next().unwrap_or("").to_string() } else { address };
                    match t.command(&what, value).await {
                        Ok(_) => link.core.note("info", format!("{}: {what}{}", link.name, if what == "play" { format!(" {}", value.round()) } else { String::new() })),
                        Err(e) => link.core.note("warn", format!("{}: {e:#}", link.name)),
                    }
                }
                Some(Cmd::Disarm) => if stop_on_disarm && showing {
                    if let Err(e) = t.command("stop", 0.0).await {
                        link.core.note("warn", format!("{}: could not stop the show: {e:#}", link.name));
                    }
                },
                Some(Cmd::Arm) => {}
                None => return Ok(()),
            }
        }
    }
    Ok(())
}
