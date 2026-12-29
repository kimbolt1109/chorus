//! The table in which Node hands a program its streams beyond the three standard ones: a count, one
//! flag byte for each stream, then one handle for each stream, without padding (the format of the
//! C runtime, STARTUPINFO's lpReserved2).

const COUNT_SIZE: usize = size_of::<i32>();
const HANDLE_SIZE: usize = size_of::<usize>();
/// The standard streams, which belong to the program.
const PROGRAM_STREAMS: usize = 3;

/// The server's own stream to the launcher, and the table without it for the program.
pub struct Split {
    pub control: usize,
    pub for_program: Vec<u8>,
}

/// None when the server gave no fourth stream, or for a table of another shape.
pub fn split(table: &[u8]) -> Option<Split> {
    let count = usize::try_from(i32::from_ne_bytes(
        table.get(..COUNT_SIZE)?.try_into().ok()?,
    ))
    .ok()?;
    if count != PROGRAM_STREAMS + 1 || table.len() < COUNT_SIZE + count * (1 + HANDLE_SIZE) {
        return None;
    }
    let (flags, handles) = table[COUNT_SIZE..].split_at(count);
    let (program_handles, control) = handles.split_at(PROGRAM_STREAMS * HANDLE_SIZE);
    Some(Split {
        control: usize::from_ne_bytes(control[..HANDLE_SIZE].try_into().ok()?),
        for_program: [
            &(PROGRAM_STREAMS as i32).to_ne_bytes()[..],
            &flags[..PROGRAM_STREAMS],
            program_handles,
        ]
        .concat(),
    })
}

#[cfg(test)]
mod tests {
    use super::split;

    fn table(handles: &[usize]) -> Vec<u8> {
        let mut bytes = (handles.len() as i32).to_ne_bytes().to_vec();
        bytes.extend((1..=handles.len()).map(|flag| flag as u8));
        bytes.extend(handles.iter().flat_map(|handle| handle.to_ne_bytes()));
        bytes
    }

    #[test]
    fn takes_the_fourth_stream_and_leaves_the_program_the_table_of_a_direct_start() {
        let split = split(&table(&[0x10, 0x20, 0x30, 0x1234_5678])).unwrap();
        assert_eq!(split.control, 0x1234_5678);
        assert_eq!(split.for_program, table(&[0x10, 0x20, 0x30]));
    }

    #[test]
    fn leaves_a_table_without_a_fourth_stream_alone() {
        assert!(split(&table(&[1, 2, 3])).is_none());
        assert!(split(&[]).is_none());
    }

    #[test]
    fn refuses_a_table_that_is_cut_short() {
        let whole = table(&[1, 2, 3, 4]);
        assert!(split(&whole[..whole.len() - 1]).is_none());
        assert!(split(&whole[..2]).is_none());
    }
}
