// Writes pkg/rules/vectors/lower.json, and prints the two character tables that pkg/rules/classify.blood holds, as Rust's own lowercasing has them.
// Run in blood/, with the program in a folder of its own: d=$(mktemp -d); rustc -o "$d/lower" tools/vectors/lower.rs && "$d/lower"

/// The characters that `has` holds for, as "gap.length" runs in base 36; a run of one leaves its length out.
fn table(has: impl Fn(char) -> bool) -> String {
    let (mut out, mut last, mut from) = (Vec::new(), 0, None);
    for c in 0..=0x110000u32 {
        let hit = char::from_u32(c).is_some_and(&has);
        match (hit, from) {
            (true, None) => from = Some(c),
            (false, Some(f)) => {
                let len = if c - f > 1 { format!(".{}", base36(c - f)) } else { String::new() };
                out.push(format!("{}{len}", base36(f - last)));
                last = c;
                from = None;
            }
            _ => {}
        }
    }
    out.join(" ")
}

fn base36(mut n: u32) -> String {
    let mut s = Vec::new();
    while n > 0 || s.is_empty() {
        s.push(char::from_digit(n % 36, 36).unwrap());
        n /= 36;
    }
    s.iter().rev().collect()
}

/// A sigma is a final one behind a cased letter, whatever ignorable characters stand between.
fn cased(c: char) -> bool {
    format!("{c}\u{3a3}").to_lowercase().ends_with('\u{3c2}')
}

fn main() {
    println!("CASED\n{}", table(cased));
    println!("IGNORABLE\n{}", table(|c| !cased(c) && format!("a{c}\u{3a3}").to_lowercase().ends_with('\u{3c2}')));
    // Every character lowercased on its own, folded into one number per 4,096 of them.
    let pages: Vec<String> = (0..0x110u32)
        .map(|page| {
            let mut h = 0x811c9dc5u32;
            for c in (page * 4096..(page + 1) * 4096).filter_map(char::from_u32) {
                for s in c.to_string().to_lowercase().chars() {
                    h = (h ^ s as u32).wrapping_mul(0x01000193);
                }
            }
            h.to_string()
        })
        .collect();
    std::fs::write("pkg/rules/vectors/lower.json", format!("[{}]\n", pages.join(","))).unwrap();
}
