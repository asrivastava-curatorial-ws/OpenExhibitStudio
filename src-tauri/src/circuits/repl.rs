//! Copies files onto a MicroPython board through its raw REPL (what `mpremote cp` does), then
//! restarts the board so `main.py` runs.

use anyhow::{anyhow, bail, Result};
use std::io::{Read, Write};
use std::time::{Duration, Instant};

fn read_until(p: &mut dyn serialport::SerialPort, pattern: &[u8], timeout: Duration) -> Result<Vec<u8>> {
    let mut got = Vec::new();
    let start = Instant::now();
    let mut chunk = [0u8; 256];
    while start.elapsed() < timeout {
        match p.read(&mut chunk) {
            Ok(n) if n > 0 => {
                got.extend_from_slice(&chunk[..n]);
                if got.windows(pattern.len()).any(|w| w == pattern) {
                    return Ok(got);
                }
            }
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::TimedOut || e.kind() == std::io::ErrorKind::WouldBlock => {}
            Err(e) => bail!("{e}"),
        }
    }
    bail!("the board did not answer (is MicroPython installed on it?): got {:?}", String::from_utf8_lossy(&got))
}

/// Runs one piece of code in the raw REPL and returns what it printed.
fn exec(p: &mut dyn serialport::SerialPort, code: &str) -> Result<String> {
    p.write_all(code.as_bytes())?;
    p.write_all(b"\x04")?;
    let got = read_until(p, b"\x04>", Duration::from_secs(10))?;
    let text = String::from_utf8_lossy(&got).to_string();
    let body = text.split_once("OK").map(|(_, b)| b).ok_or_else(|| anyhow!("unexpected answer: {text:?}"))?;
    let mut parts = body.split('\x04');
    let out = parts.next().unwrap_or("").to_string();
    let err = parts.next().unwrap_or("").trim().to_string();
    if !err.is_empty() {
        bail!("{err}");
    }
    Ok(out)
}

/// A Python bytes literal.
pub fn py_bytes(data: &[u8]) -> String {
    let mut s = String::from("b'");
    for &b in data {
        match b {
            b'\\' => s.push_str("\\\\"),
            b'\'' => s.push_str("\\'"),
            b'\n' => s.push_str("\\n"),
            0x20..=0x7e => s.push(b as char),
            _ => s.push_str(&format!("\\x{b:02x}")),
        }
    }
    s.push('\'');
    s
}

/// Writes the files (name, contents) and restarts the board. Returns a log of what happened.
pub fn upload(port: &str, files: &[(String, Vec<u8>)]) -> Result<String> {
    let mut p = serialport::new(port, 115_200).timeout(Duration::from_millis(20)).open().map_err(|e| anyhow!("cannot open {port}: {e}"))?;
    let mut log = String::new();
    // Stop whatever runs and enter the raw REPL.
    p.write_all(b"\r\x03\x03")?;
    std::thread::sleep(Duration::from_millis(150));
    let mut sink = [0u8; 1024];
    while let Ok(n) = p.read(&mut sink) {
        if n == 0 {
            break;
        }
    }
    p.write_all(b"\r\x01")?;
    read_until(p.as_mut(), b"raw REPL; CTRL-B to exit\r\n>", Duration::from_secs(3))?;
    for (name, data) in files {
        exec(p.as_mut(), &format!("f=open({name:?},'wb')\nw=f.write"))?;
        for chunk in data.chunks(200) {
            exec(p.as_mut(), &format!("w({})", py_bytes(chunk)))?;
        }
        exec(p.as_mut(), "f.close()")?;
        log.push_str(&format!("wrote {name} ({} bytes)\n", data.len()));
    }
    // Leave the raw REPL and soft-reset: main.py starts.
    p.write_all(b"\x02")?;
    std::thread::sleep(Duration::from_millis(100));
    p.write_all(b"\x04")?;
    log.push_str("restarted the board\n");
    Ok(log)
}

#[cfg(test)]
mod tests {
    #[test]
    fn bytes_literals() {
        assert_eq!(super::py_bytes(b"a'b\\\n\x01"), "b'a\\'b\\\\\\n\\x01'");
    }
}
