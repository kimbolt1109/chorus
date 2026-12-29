//! Splits the launcher's own command line. The program's part is never parsed, only cut off, so
//! its quoting cannot change.

const SPACE: u16 = b' ' as u16;
const TAB: u16 = b'\t' as u16;
const QUOTE: u16 = b'"' as u16;

/// The program file and the command line it receives, both ending in NUL.
pub struct Launch {
    pub program: Vec<u16>,
    pub command_line: Vec<u16>,
}

/// None when there is no program or no command line for it.
pub fn split(own: &[u16]) -> Option<Launch> {
    let (_launcher, rest) = first_token(own);
    let (program, rest) = first_token(rest);
    if program.is_empty() || rest.is_empty() {
        return None;
    }
    Some(Launch {
        program: with_nul(program),
        command_line: with_nul(rest),
    })
}

/// A file name in quotes or up to the next blank (a Windows path cannot contain a quote), and what
/// follows the blanks behind it.
fn first_token(text: &[u16]) -> (&[u16], &[u16]) {
    let (token, rest) = if text.first() == Some(&QUOTE) {
        let inner = &text[1..];
        let end = inner.iter().position(|unit| *unit == QUOTE);
        let end = end.unwrap_or(inner.len());
        (&inner[..end], inner.get(end + 1..).unwrap_or(&[]))
    } else {
        let end = text.iter().position(|unit| is_blank(*unit));
        text.split_at(end.unwrap_or(text.len()))
    };
    let start = rest.iter().position(|unit| !is_blank(*unit));
    (token, &rest[start.unwrap_or(rest.len())..])
}

fn is_blank(unit: u16) -> bool {
    unit == SPACE || unit == TAB
}

fn with_nul(text: &[u16]) -> Vec<u16> {
    text.iter().copied().chain([0]).collect()
}

#[cfg(test)]
mod tests {
    use super::split;

    fn parts(own: &str) -> Option<(String, String)> {
        let wide: Vec<u16> = own.encode_utf16().collect();
        split(&wide).map(|launch| (text(&launch.program), text(&launch.command_line)))
    }

    fn text(wide: &[u16]) -> String {
        assert_eq!(wide.last(), Some(&0));
        String::from_utf16(&wide[..wide.len() - 1]).unwrap()
    }

    #[test]
    fn cuts_off_the_launcher_and_the_program_and_keeps_the_rest_as_it_is() {
        assert_eq!(
            parts(r#"uriel-launcher C:\bin\claude.exe C:\bin\claude.exe -p "a \"b\"  c" "" x\"#),
            Some((
                r"C:\bin\claude.exe".into(),
                r#"C:\bin\claude.exe -p "a \"b\"  c" "" x\"#.into()
            ))
        );
    }

    #[test]
    fn reads_a_program_file_in_quotes() {
        assert_eq!(
            parts(r#""C:\a b\l.exe" "C:\Program Files\x.exe" "C:\Program Files\x.exe" /c ""q" w""#),
            Some((
                r"C:\Program Files\x.exe".into(),
                r#""C:\Program Files\x.exe" /c ""q" w""#.into()
            ))
        );
    }

    #[test]
    fn keeps_text_outside_ascii() {
        assert_eq!(
            parts("l C:\\한글.exe 한글.exe \u{1F600}"),
            Some(("C:\\한글.exe".into(), "한글.exe \u{1F600}".into()))
        );
    }

    #[test]
    fn refuses_a_command_line_without_a_program() {
        assert_eq!(parts(""), None);
        assert_eq!(parts("uriel-launcher"), None);
        assert_eq!(parts(r"uriel-launcher C:\x.exe "), None);
    }
}
