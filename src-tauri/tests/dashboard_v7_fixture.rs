use lgo_sidian_lib::core::dashboard::list_dashboard;
use std::{env, fs, path::Path, time::Instant};

#[test]
#[ignore = "opt-in: requires the isolated dashboard-v7-browser.py fixture"]
fn dashboard_v7_fixture_core_latency() {
    let path =
        env::var_os("LGO_SIDIAN_DASHBOARD_BENCH_FIXTURE").expect("isolated fixture required");
    let vault = fs::canonicalize(path).expect("missing fixture");
    let parent = vault.parent().expect("missing fixture parent");
    let temp = fs::canonicalize(env::temp_dir()).unwrap();
    assert_eq!(vault.file_name().unwrap(), "vault");
    assert_eq!(parent.parent(), Some(temp.as_path()));
    assert!(parent
        .file_name()
        .unwrap()
        .to_string_lossy()
        .starts_with("lgo-dashboard-v7-"));
    assert_fixture(&vault);

    let mut times = Vec::new();
    for _ in 0..30 {
        let start = Instant::now();
        let catalog = list_dashboard(&vault).expect("fixture catalog");
        times.push(start.elapsed().as_secs_f64() * 1000.);
        assert_eq!(catalog.files.len(), 8000);
    }
    times.sort_by(f64::total_cmp);
    println!(
        "Rust list_dashboard only, n=30, p50/p95={:.1}/{:.1} ms",
        (times[14] + times[15]) / 2.,
        times[28]
    );
}

fn assert_fixture(vault: &Path) {
    // Refuse a similarly named empty temporary directory, or arbitrary input.
    let marker = fs::read_to_string(vault.join("G00/N00.md")).unwrap();
    assert_eq!(
        marker.replace("\r\n", "\n"),
        "---\nproject: G00\n---\n# Note\n\n#fixture [[N01]]\n"
    );
}
