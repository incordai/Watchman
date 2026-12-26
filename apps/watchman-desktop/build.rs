fn main() {
    println!("cargo:rerun-if-changed=icons/icon.ico");
    println!("cargo:rerun-if-changed=icons/32x32.png");

    #[cfg(windows)]
    {
        let mut res = winresource::WindowsResource::new();
        res.set_icon("icons/icon.ico");
        res.set("ProductName", "Watchman");
        res.set("FileDescription", "Watchman");
        res.set("CompanyName", "Incord Ai");
        res.set("LegalCopyright", "Copyright (c) 2026-2027 Incord Ai");
        res.set("OriginalFilename", "watchman.exe");
        if let Err(err) = res.compile() {
            println!("cargo:warning=Could not embed Windows icon resource: {err}");
        }
    }
}
