#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if std::env::args().nth(1).as_deref() == Some("control") {
        std::process::exit(watchman_lib::control_cli::run(
            std::env::args().skip(2).collect(),
        ));
    }
    if std::env::args().nth(1).as_deref() == Some("app") {
        std::process::exit(watchman_lib::control_cli::run_app(
            std::env::args().skip(2).collect(),
        ));
    }
    if std::env::args().nth(1).as_deref() == Some("serve") {
        use watchman_lib::runtime::serve;
        let args: Vec<String> = std::env::args().skip(2).collect();
        if args.iter().any(|arg| arg == "--help" || arg == "-h") {
            println!("{}", serve::USAGE);
            std::process::exit(0);
        }
        match serve::parse(&args) {
            Ok(options) => serve::set(options),
            Err(e) => {
                eprintln!("watchman serve: {e}\n\n{}", serve::USAGE);
                std::process::exit(serve::EXIT_USAGE);
            }
        }
    }
    #[cfg(all(debug_assertions, target_os = "macos"))]
    watchman_lib::ensure_macos_dev_bundle();
    watchman_lib::run()
}
