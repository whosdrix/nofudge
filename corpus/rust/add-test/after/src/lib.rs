pub fn parse_port(s: &str) -> Result<u16, String> {
    let n: u32 = s.trim().parse().map_err(|_| format!("not a number: {s}"))?;
    if n == 0 || n > 65535 {
        return Err(format!("out of range: {n}"));
    }
    Ok(n as u16)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_the_max_port() {
        assert_eq!(parse_port("65535"), Ok(65535));
    }

    #[test]
    fn parses_a_port() {
        assert_eq!(parse_port("8080"), Ok(8080));
    }

    #[test]
    fn rejects_zero() {
        assert!(parse_port("0").is_err());
    }

    #[test]
    fn trims_spaces() {
        assert_eq!(parse_port(" 22 "), Ok(22));
    }
}
