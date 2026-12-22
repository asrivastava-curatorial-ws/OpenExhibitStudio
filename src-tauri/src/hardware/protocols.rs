//! Wire formats, kept free of I/O so they can be tested: OES1 frames (the supplied Arduino and
//! ESP32 firmware), text lines, Firmata, Art-Net and sACN (E1.31).

use serde_json::Value;

// ---------------------------------------------------------------- OES1 (OpenExhibit firmware)

#[derive(Debug, PartialEq)]
pub enum Oes1 {
    Boot(String),
    Hello { device: String, token: String, firmware: String, channels: Vec<String> },
    Alive(String),
    In { token: String, channel: String, value: f64 },
    Armed(String),
    Ack { token: String, seq: u32 },
    Err { token: String, reason: String },
}

pub fn parse_oes1(line: &str) -> Option<Oes1> {
    let parts: Vec<&str> = line.split_whitespace().collect();
    match parts.as_slice() {
        ["BOOT", id] => Some(Oes1::Boot(id.to_string())),
        ["HELLO", "1", device, token, firmware, caps] => Some(Oes1::Hello { device: device.to_string(), token: token.to_string(), firmware: firmware.to_string(), channels: caps.split(',').map(str::to_string).collect() }),
        ["HELLO", "1", device, token, firmware] => Some(Oes1::Hello { device: device.to_string(), token: token.to_string(), firmware: firmware.to_string(), channels: vec![] }),
        ["ALIVE", t] => Some(Oes1::Alive(t.to_string())),
        ["IN", t, ch, v] => Some(Oes1::In { token: t.to_string(), channel: ch.to_string(), value: v.parse().ok()? }),
        ["ARMED", t] => Some(Oes1::Armed(t.to_string())),
        ["ACK", t, seq] => Some(Oes1::Ack { token: t.to_string(), seq: seq.parse().ok()? }),
        ["ERR", t, reason @ ..] => Some(Oes1::Err { token: t.to_string(), reason: reason.join(" ") }),
        _ => None,
    }
}

/// 12 hex characters, fresh for each connection.
pub fn session_token() -> String {
    crate::util::random_secret(6)
}

// ---------------------------------------------------------------- text lines

/// "dial 72", "dial,72", "dial=72", "dial:72" or {"channel":"dial","value":72}.
pub fn parse_line(line: &str) -> Option<(String, Value)> {
    let line = line.trim();
    if line.is_empty() {
        return None;
    }
    if line.starts_with('{') {
        let v: Value = serde_json::from_str(line).ok()?;
        let ch = v.get("channel").or_else(|| v.get("name"))?.as_str()?.to_string();
        return Some((ch, v.get("value").cloned().unwrap_or(Value::Null)));
    }
    let (name, value) = line.split_once([' ', ',', '=', ':', '\t'])?;
    let value = value.trim();
    let v = value.parse::<f64>().map(crate::util::json_num).unwrap_or_else(|_| Value::String(value.chars().take(120).collect()));
    Some((name.trim().to_string(), v))
}

// ---------------------------------------------------------------- Firmata

pub const FIRMATA_ANALOG: u8 = 0xE0;
pub const FIRMATA_DIGITAL: u8 = 0x90;
pub const FIRMATA_REPORT_ANALOG: u8 = 0xC0;
pub const FIRMATA_REPORT_DIGITAL: u8 = 0xD0;
pub const FIRMATA_SET_PIN_MODE: u8 = 0xF4;
pub const FIRMATA_SET_DIGITAL: u8 = 0xF5;
pub const FIRMATA_VERSION: u8 = 0xF9;
pub const SYSEX_START: u8 = 0xF0;
pub const SYSEX_END: u8 = 0xF7;

#[derive(Debug, PartialEq)]
pub enum FirmataMsg {
    Analog { pin: u8, value: u16 },
    Digital { port: u8, mask: u16 },
    Version(u8, u8),
}

/// Incremental parser for the Firmata byte stream.
#[derive(Default)]
pub struct FirmataParser {
    buf: Vec<u8>,
    in_sysex: bool,
}

impl FirmataParser {
    pub fn push(&mut self, byte: u8) -> Option<FirmataMsg> {
        if self.in_sysex {
            if byte == SYSEX_END {
                self.in_sysex = false;
                self.buf.clear();
            }
            return None;
        }
        if byte == SYSEX_START {
            self.in_sysex = true;
            return None;
        }
        if byte & 0x80 != 0 {
            self.buf.clear();
        }
        self.buf.push(byte);
        if self.buf.len() == 3 {
            let cmd = self.buf[0];
            let (lsb, msb) = (self.buf[1] as u16, self.buf[2] as u16);
            self.buf.clear();
            return match cmd & 0xF0 {
                FIRMATA_ANALOG => Some(FirmataMsg::Analog { pin: cmd & 0x0F, value: lsb | (msb << 7) }),
                FIRMATA_DIGITAL => Some(FirmataMsg::Digital { port: cmd & 0x0F, mask: lsb | (msb << 7) }),
                _ if cmd == FIRMATA_VERSION => Some(FirmataMsg::Version(lsb as u8, msb as u8)),
                _ => None,
            };
        }
        None
    }
}

pub fn firmata_pin_mode(pin: u8, mode: u8) -> Vec<u8> {
    vec![FIRMATA_SET_PIN_MODE, pin, mode]
}
pub fn firmata_digital_write(pin: u8, high: bool) -> Vec<u8> {
    vec![FIRMATA_SET_DIGITAL, pin, high as u8]
}
pub fn firmata_analog_write(pin: u8, value: u16) -> Vec<u8> {
    if pin < 16 {
        vec![FIRMATA_ANALOG | pin, (value & 0x7F) as u8, ((value >> 7) & 0x7F) as u8]
    } else {
        // EXTENDED_ANALOG sysex for pins above 15.
        vec![SYSEX_START, 0x6F, pin, (value & 0x7F) as u8, ((value >> 7) & 0x7F) as u8, SYSEX_END]
    }
}

// ---------------------------------------------------------------- Art-Net and sACN

pub fn artnet_dmx(universe: u16, sequence: u8, data: &[u8; 512]) -> Vec<u8> {
    let mut p = Vec::with_capacity(18 + 512);
    p.extend_from_slice(b"Art-Net\0");
    p.extend_from_slice(&0x5000u16.to_le_bytes()); // OpDmx
    p.extend_from_slice(&[0, 14]); // protocol version 14
    p.push(sequence);
    p.push(0); // physical
    p.extend_from_slice(&universe.to_le_bytes());
    p.extend_from_slice(&512u16.to_be_bytes());
    p.extend_from_slice(data);
    p
}

pub fn parse_artnet(p: &[u8]) -> Option<(u16, Vec<u8>)> {
    if p.len() < 18 || &p[..8] != b"Art-Net\0" || u16::from_le_bytes([p[8], p[9]]) != 0x5000 {
        return None;
    }
    let universe = u16::from_le_bytes([p[14], p[15]]);
    let len = u16::from_be_bytes([p[16], p[17]]) as usize;
    Some((universe, p.get(18..18 + len)?.to_vec()))
}

pub fn sacn_packet(universe: u16, sequence: u8, cid: &[u8; 16], source: &str, data: &[u8; 512]) -> Vec<u8> {
    sacn_packet_priority(universe, sequence, cid, source, 100, data)
}

/// An sACN data packet with a priority (0–200; receivers take the highest source).
pub fn sacn_packet_priority(universe: u16, sequence: u8, cid: &[u8; 16], source: &str, priority: u8, data: &[u8; 512]) -> Vec<u8> {
    let mut p = vec![0u8; 126 + 512];
    // Root layer
    p[0..2].copy_from_slice(&0x0010u16.to_be_bytes());
    p[4..16].copy_from_slice(b"ASC-E1.17\0\0\0");
    let root_len = (p.len() - 16) as u16 | 0x7000;
    p[16..18].copy_from_slice(&root_len.to_be_bytes());
    p[18..22].copy_from_slice(&0x0000_0004u32.to_be_bytes());
    p[22..38].copy_from_slice(cid);
    // Framing layer
    let frame_len = (p.len() - 38) as u16 | 0x7000;
    p[38..40].copy_from_slice(&frame_len.to_be_bytes());
    p[40..44].copy_from_slice(&0x0000_0002u32.to_be_bytes());
    let name = source.as_bytes();
    p[44..44 + name.len().min(63)].copy_from_slice(&name[..name.len().min(63)]);
    p[108] = priority.min(200);
    p[111] = sequence;
    p[113..115].copy_from_slice(&universe.to_be_bytes());
    // DMP layer
    let dmp_len = (p.len() - 115) as u16 | 0x7000;
    p[115..117].copy_from_slice(&dmp_len.to_be_bytes());
    p[117] = 0x02;
    p[118] = 0xA1;
    p[121..123].copy_from_slice(&1u16.to_be_bytes());
    p[123..125].copy_from_slice(&513u16.to_be_bytes());
    p[125] = 0; // start code
    p[126..].copy_from_slice(data);
    p
}

/// The source id (CID) of an sACN packet.
pub fn sacn_cid(p: &[u8]) -> Option<[u8; 16]> {
    p.get(22..38)?.try_into().ok()
}

pub fn parse_sacn(p: &[u8]) -> Option<(u16, Vec<u8>)> {
    if p.len() < 126 || &p[4..13] != b"ASC-E1.17" {
        return None;
    }
    let universe = u16::from_be_bytes([p[113], p[114]]);
    let count = u16::from_be_bytes([p[123], p[124]]) as usize;
    if count == 0 || p[125] != 0 {
        return None;
    }
    Some((universe, p.get(126..125 + count)?.to_vec()))
}

/// Multicast group for an sACN universe (239.255.hi.lo).
pub fn sacn_multicast(universe: u16) -> std::net::Ipv4Addr {
    std::net::Ipv4Addr::new(239, 255, (universe >> 8) as u8, (universe & 0xFF) as u8)
}

// ---------------------------------------------------------------- binary fields (HID, raw frames)

/// Reads a typed field ("u8:3", "s16le:4", "f32be:8") from a report.
pub fn read_field(report: &[u8], spec: &str) -> Option<f64> {
    let (ty, off) = spec.split_once(':')?;
    let off: usize = off.parse().ok()?;
    let b = |n: usize| report.get(off..off + n);
    Some(match ty {
        "u8" => *report.get(off)? as f64,
        "s8" => *report.get(off)? as i8 as f64,
        "u16le" => u16::from_le_bytes(b(2)?.try_into().ok()?) as f64,
        "u16be" => u16::from_be_bytes(b(2)?.try_into().ok()?) as f64,
        "s16le" => i16::from_le_bytes(b(2)?.try_into().ok()?) as f64,
        "s16be" => i16::from_be_bytes(b(2)?.try_into().ok()?) as f64,
        "u32le" => u32::from_le_bytes(b(4)?.try_into().ok()?) as f64,
        "f32le" => f32::from_le_bytes(b(4)?.try_into().ok()?) as f64,
        "f32be" => f32::from_be_bytes(b(4)?.try_into().ok()?) as f64,
        "bit" => {
            let (byte, bit) = (off / 8, off % 8);
            ((report.get(byte)? >> bit) & 1) as f64
        }
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn oes1_frames() {
        assert_eq!(parse_oes1("BOOT 1a2b"), Some(Oes1::Boot("1a2b".into())));
        assert_eq!(parse_oes1("IN abc dial 512"), Some(Oes1::In { token: "abc".into(), channel: "dial".into(), value: 512.0 }));
        match parse_oes1("HELLO 1 uno abc 0.3 dial,button,led").unwrap() {
            Oes1::Hello { channels, .. } => assert_eq!(channels, vec!["dial", "button", "led"]),
            _ => panic!(),
        }
        assert_eq!(parse_oes1("ACK abc 7"), Some(Oes1::Ack { token: "abc".into(), seq: 7 }));
        assert!(parse_oes1("garbage").is_none());
    }

    #[test]
    fn lines() {
        assert_eq!(parse_line("dial 72").unwrap().1, serde_json::json!(72));
        assert_eq!(parse_line("dial,7.5").unwrap().1, serde_json::json!(7.5));
        assert_eq!(parse_line("{\"channel\":\"page\",\"value\":3}").unwrap().0, "page");
        assert_eq!(parse_line("rfid=04A2B3").unwrap().1, serde_json::json!("04A2B3"));
    }

    #[test]
    fn firmata_stream() {
        let mut p = FirmataParser::default();
        let bytes = [0xF0, 0x79, 1, 2, 0xF7, 0xE0 | 2, 0x7F, 0x07, 0x90, 0b0000_0101, 0];
        let msgs: Vec<_> = bytes.iter().filter_map(|b| p.push(*b)).collect();
        assert_eq!(msgs, vec![FirmataMsg::Analog { pin: 2, value: 1023 }, FirmataMsg::Digital { port: 0, mask: 5 }]);
    }

    #[test]
    fn dmx_round_trips() {
        let mut data = [0u8; 512];
        data[0] = 255;
        data[511] = 7;
        let (u, d) = parse_artnet(&artnet_dmx(3, 1, &data)).unwrap();
        assert_eq!((u, d[0], d[511]), (3, 255, 7));
        let (u, d) = parse_sacn(&sacn_packet(9, 1, &[1; 16], "test", &data)).unwrap();
        assert_eq!((u, d.len(), d[0], d[511]), (9, 512, 255, 7));
        assert_eq!(sacn_multicast(257).octets(), [239, 255, 1, 1]);
    }

    #[test]
    fn fields() {
        let r = [1u8, 0xFE, 0x34, 0x12];
        assert_eq!(read_field(&r, "u8:0"), Some(1.0));
        assert_eq!(read_field(&r, "s8:1"), Some(-2.0));
        assert_eq!(read_field(&r, "u16le:2"), Some(0x1234 as f64));
        assert_eq!(read_field(&r, "bit:8"), Some(0.0));
    }
}
