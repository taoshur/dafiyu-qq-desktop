fn main() {
    println!("cargo:rerun-if-changed=prices.tmp");
    println!("cargo:rerun-if-changed=ui");
    println!("cargo:rerun-if-changed=channels.tmp");
    println!("cargo:rerun-if-changed=node.tmp");
    println!("cargo:rerun-if-changed=catalog.tmp");
    println!(
        "cargo:rustc-env=DF_NODE={}",
        std::fs::read_to_string("node.tmp").expect("node scripts/prepare.cjs")
    );
    tauri_build::build()
}
