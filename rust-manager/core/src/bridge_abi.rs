//! Only the unmodified 4.1 through 4.14 loaders may use the bundled 4.15 binding in memory.
pub fn compatible(rel: &str, local: &[u8], stock: &[u8]) -> bool {
    if local == stock {
        return true;
    }
    if rel != "src/native.js" {
        return false;
    }
    let Ok(binding) = std::str::from_utf8(stock) else {
        return false;
    };
    let check = "core.coreVersion() !== '4.15.0'";
    binding.matches(check).count() == 1
        && [
            "4.1.0", "4.2.0", "4.3.0", "4.4.0", "4.5.0", "4.6.0", "4.7.0", "4.8.0", "4.9.0", "4.10.0", "4.11.0", "4.12.0", "4.13.0", "4.14.0",
        ]
        .iter()
        .any(|v| {
            binding
                .replacen(check, &format!("core.coreVersion() !== '{v}'"), 1)
                .as_bytes()
                == local
        })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scope_loader_compatibility() {
        let stock = include_bytes!("../adapter/native.js");
        let old = std::str::from_utf8(stock)
            .unwrap()
            .replace("4.15.0", "4.1.0");
        for version in ["4.11.0", "4.12.0", "4.13.0", "4.14.0"] {
            let prior = std::str::from_utf8(stock).unwrap().replace("4.15.0", version);
            assert!(compatible("src/native.js", prior.as_bytes(), stock));
        }
        assert_ne!(stock.as_slice(), old.as_bytes());
        assert!(compatible("src/native.js", old.as_bytes(), stock));
        assert!(!compatible(
            "scripts/start-bridge.mjs",
            old.as_bytes(),
            stock
        ));
        assert!(!compatible(
            "src/native.js",
            format!("{old} ").as_bytes(),
            stock
        ));
        assert!(!compatible(
            "src/native.js",
            old.replace("4.1.0", "4.0.0").as_bytes(),
            stock
        ));
    }
}
