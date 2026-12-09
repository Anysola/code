//! Signing in with a Code pack's code alone (`/pack/login`, `/pack/add`): the stored credential,
//! each error's text, and the code never leaving the request body.

use anysola_core::gateway::{Gateway, Token};
use anysola_core::storage::Db;
use anysola_testkit::{DEVICE_TOKEN, FakeGateway, PACK_TOKEN, Reply};

fn gateway() -> FakeGateway {
    FakeGateway::start(|_, _| Reply::Sse {
        body: String::new(),
    })
}

fn run<T>(future: impl std::future::Future<Output = T>) -> T {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(future)
}

fn db(dir: &tempfile::TempDir) -> Db {
    Db::open(&dir.path().join("anysola.db")).unwrap()
}

#[test]
fn a_code_signs_in_and_stores_a_usable_login() {
    let fake = gateway();
    let dir = tempfile::tempdir().unwrap();
    let db = db(&dir);
    let gateway = Gateway::with_base(fake.url.clone(), None);
    let login = run(gateway.pack_login("  ABC-12345678\n", "Laptop")).unwrap();
    assert!(login.fresh);
    assert_eq!(login.credential["methodID"], "pack");
    assert_eq!(login.credential["access"], PACK_TOKEN);
    run(gateway.replace_login(&db, &login.credential)).unwrap();
    assert_eq!(
        Token::resolve(&db).unwrap(),
        Some(Token::Login(PACK_TOKEN.into()))
    );
    let sent = fake.requests_to("/v1/code/pack/login");
    assert_eq!(sent.len(), 1);
    let body = sent[0].json();
    assert_eq!(body["code"], "abc-12345678", "trimmed and lower case");
    assert_eq!(body["deviceName"], "Laptop");
    assert_eq!(body["acceptTerms"], true);
    assert!(
        body["client"]
            .as_str()
            .unwrap()
            .starts_with("anysola-code/")
    );
    assert!(sent[0].header("authorization").is_none());
}

#[test]
fn each_error_reads_plainly() {
    let fake = gateway();
    let gateway = Gateway::with_base(fake.url.clone(), None);
    let say = |code: &str| run(gateway.pack_login(code, "Laptop")).unwrap_err();
    assert_eq!(
        say("nfd-00000001"),
        "That code doesn’t open Anysola Code. Check it and try again."
    );
    assert_eq!(say("pau-00000001"), "This code is paused.");
    assert_eq!(say("exp-00000001"), "This code has expired.");
    // Code switched off (503) and a blocked country (403): the server's own words, whatever the status.
    assert_eq!(
        say("off-00000001"),
        "Anysola Code is paused right now. Try again later."
    );
    assert_eq!(
        say("reg-00000001"),
        "Anysola Code is not available in your region."
    );
    assert_eq!(
        say("rat-00000001"),
        "Too many attempts. Try again in 2 minutes."
    );
    assert_eq!(
        say("una-00000001"),
        "Couldn’t check the code right now. Try again in a moment."
    );
    let gone = Gateway::with_base("http://127.0.0.1:9".into(), None);
    assert!(
        run(gone.pack_login("abc-12345678", "Laptop"))
            .unwrap_err()
            .starts_with("Cannot reach ")
    );
}

#[test]
fn a_second_login_replaces_the_stored_one() {
    let fake = gateway();
    let dir = tempfile::tempdir().unwrap();
    let db = db(&dir);
    let gateway = Gateway::with_base(fake.url.clone(), None);
    let device = serde_json::json!({"type": "oauth", "methodID": "device", "refresh": "",
        "access": DEVICE_TOKEN, "expires": 0, "metadata": {}});
    db.insert_anysola_login(&device).unwrap();
    let login = run(gateway.pack_login("abc-12345678", "Laptop")).unwrap();
    run(gateway.replace_login(&db, &login.credential)).unwrap();
    assert_eq!(db.anysola_login().unwrap().as_deref(), Some(PACK_TOKEN));
    let revokes = fake
        .requests()
        .into_iter()
        .filter(|r| r.path.ends_with("/revoke"))
        .count();
    assert_eq!(revokes, 1, "the earlier login is revoked");
}

#[test]
fn add_sends_the_token_and_maps_errors() {
    let fake = gateway();
    let gateway = Gateway::with_base(fake.url.clone(), Some(Token::Login(PACK_TOKEN.into())));
    let added = run(gateway.pack_add(" DEF-87654321 ")).unwrap();
    assert_eq!(added["ok"], true);
    assert_eq!(added["pack"]["id"], "pk1");
    let sent = fake.requests_to("/v1/code/pack/add");
    assert_eq!(sent[0].json()["code"], "def-87654321");
    assert_eq!(
        sent[0].header("authorization"),
        Some(format!("Bearer {PACK_TOKEN}").as_str())
    );
    let say = |code: &str| run(gateway.pack_add(code)).unwrap_err();
    assert_eq!(say("use-00000001"), "That code is already in use.");
    assert_eq!(
        say("acc-00000001"),
        "Redeem this code at https://code.anysola.com/."
    );
    assert_eq!(say("exp-00000001"), "This code has expired.");
    assert_eq!(
        say("off-00000001"),
        "Anysola Code is paused right now. Try again later."
    );
    assert_eq!(
        say("reg-00000001"),
        "Anysola Code is not available in your region."
    );
}
