use super::*;

const TOKEN: &str = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcde";

fn link(src: &str) -> String {
    format!("anysola-code://handoff?src={src}")
}

fn enc(src: &str) -> String {
    // What `encodeURIComponent` gives for these URLs.
    src.replace(':', "%3A").replace('/', "%2F")
}

fn accept(l: &str) -> Result<String, &'static str> {
    source_of(l, &[CHAT_PREFIX])
}

#[test]
fn the_link_chat_makes_is_accepted() {
    let src = format!("{CHAT_PREFIX}{TOKEN}");
    assert_eq!(accept(&link(&enc(&src))), Ok(src.clone()));
    // Not encoded at all, a slash after the host, the scheme in capitals: still the same ticket.
    assert_eq!(accept(&link(&src)), Ok(src.clone()));
    assert_eq!(
        accept(&format!("anysola-code://handoff/?src={}", enc(&src))),
        Ok(src.clone())
    );
    assert_eq!(
        accept(&format!("ANYSOLA-CODE://handoff?src={}", enc(&src))),
        Ok(src)
    );
}

#[test]
fn every_other_link_is_refused() {
    let t = TOKEN;
    let bad = [
        // Another host that starts with Chat's.
        format!("https://chat.anysola.com.evil.com/api/chat/handoff/{t}"),
        format!("https://chat.anysola.com@evil.com/api/chat/handoff/{t}"),
        format!("https://user:pw@chat.anysola.com/api/chat/handoff/{t}"),
        format!("https://evil.com/https://chat.anysola.com/api/chat/handoff/{t}"),
        // Plain http, a port, case.
        format!("http://chat.anysola.com/api/chat/handoff/{t}"),
        format!("https://chat.anysola.com:443/api/chat/handoff/{t}"),
        format!("https://CHAT.ANYSOLA.COM/api/chat/handoff/{t}"),
        format!("HTTPS://chat.anysola.com/api/chat/handoff/{t}"),
        // IDN look-alikes (Cyrillic а, punycode).
        format!("https://chat.аnysola.com/api/chat/handoff/{t}"),
        format!("https://chat.xn--nysola-7ve.com/api/chat/handoff/{t}"),
        // Another path, traversal, encoded traversal.
        format!("https://chat.anysola.com/api/chat/other/{t}"),
        format!("https://chat.anysola.com/api/chat/handoff/../../admin/{t}"),
        format!("https://chat.anysola.com/api/chat/handoff/%2e%2e%2f{t}"),
        format!("https://chat.anysola.com/api/chat/handoff/{t}/extra"),
        // Query, fragment, whitespace.
        format!("https://chat.anysola.com/api/chat/handoff/{t}?x=1"),
        format!("https://chat.anysola.com/api/chat/handoff/{t}#x"),
        format!("https://chat.anysola.com/api/chat/handoff/{t} "),
        format!(" https://chat.anysola.com/api/chat/handoff/{t}"),
        format!("https://chat.anysola.com/api/chat/handoff/{t}\n"),
        // Token too short, too long, odd characters.
        "https://chat.anysola.com/api/chat/handoff/abc".to_string(),
        format!(
            "https://chat.anysola.com/api/chat/handoff/{}",
            "a".repeat(129)
        ),
        format!("https://chat.anysola.com/api/chat/handoff/{t}.json"),
        "https://chat.anysola.com/api/chat/handoff/".to_string(),
        // A local stub without the debug prefix set.
        format!("http://127.0.0.1:8080/api/chat/handoff/{t}"),
    ];
    for src in &bad {
        assert_eq!(accept(&link(&enc(src))), Err(REFUSED), "{src}");
        assert_eq!(accept(&link(src)), Err(REFUSED), "raw {src}");
    }
}

#[test]
fn the_link_itself_must_be_exact() {
    let src = enc(&format!("{CHAT_PREFIX}{TOKEN}"));
    let bad = [
        format!("anysola-code://handoff?src={src}&src={src}"),
        format!("anysola-code://handoff?src={src}&x=1"),
        format!("anysola-code://handoff?src={src};x=1"),
        format!("anysola-code://handoff?src={src}#frag"),
        format!("anysola-code://handoff?x=1&src={src}"),
        format!("anysola-code://handoff?SRC={src}"),
        format!("anysola-code://other?src={src}"),
        format!("anysola-code://handoffx?src={src}"),
        format!("anysola-code:handoff?src={src}"),
        format!("anysola-codex://handoff?src={src}"),
        format!("anysola-code://handoff?src={src} "),
        format!("anysola-code://handoff?src={src}%20"),
        format!("anysola-code://handoff?src={src}%0a"),
        // Double encoding decodes once to `%3A…`, which is not a URL.
        format!("anysola-code://handoff?src={}", src.replace('%', "%25")),
        // Broken escapes, non-ASCII.
        format!("anysola-code://handoff?src={src}%"),
        format!("anysola-code://handoff?src={src}%zz"),
        format!("anysola-code://handoff?src={src}é"),
        format!("anysola-code://handoff?src={src}%C3%A9"),
        "anysola-code://handoff".to_string(),
        "anysola-code://handoff?src=".to_string(),
    ];
    for l in &bad {
        assert_eq!(accept(l), Err(REFUSED), "{l}");
    }
}

#[test]
fn the_dev_prefix_is_a_local_stub_only() {
    assert!(dev_prefix_ok("http://127.0.0.1:8123/api/chat/handoff/"));
    for no in [
        "http://127.0.0.1/api/chat/handoff/",
        "http://127.0.0.1:/api/chat/handoff/",
        "http://127.0.0.1:123456/api/chat/handoff/",
        "http://localhost:8123/api/chat/handoff/",
        "http://127.0.0.1:8123@evil.com/api/chat/handoff/",
        "http://127.0.0.1:8123/api/chat/handoff",
        "https://evil.com/api/chat/handoff/",
    ] {
        assert!(!dev_prefix_ok(no), "{no}");
    }
    let prefix = "http://127.0.0.1:8123/api/chat/handoff/";
    let src = format!("{prefix}{TOKEN}");
    assert_eq!(
        source_of(&link(&enc(&src)), &[CHAT_PREFIX, prefix]),
        Ok(src)
    );
}

#[test]
fn the_link_is_found_among_arguments() {
    let l = link("x");
    assert_eq!(
        link_in_args(["/usr/bin/anysola-desktop", "--flag", l.as_str()]),
        Some(l.clone())
    );
    assert_eq!(
        link_in_args(["app", "ANYSOLA-CODE://x"]),
        Some("ANYSOLA-CODE://x".into())
    );
    assert_eq!(link_in_args(["app", "https://x", "anysola-cod"]), None);
}

fn payload_json(files: serde_json::Value) -> Vec<u8> {
    serde_json::to_vec(&serde_json::json!({
        "version": 1,
        "title": "Landing page",
        "conversationTitle": "Build a \u{202e}landing\npage",
        "summary": "Continued from the Anysola Chat: 2 messages, 1 file.",
        "transcript": "## You\n\nMake it.\n\n## Anysola\n\nDone.",
        "files": files,
    }))
    .unwrap()
}

#[test]
fn payloads_are_checked() {
    let p = parse_payload(&payload_json(serde_json::json!([
        {"name": "../../etc/passwd", "content": "x"},
        {"name": "index.html", "content": "<h1>hi</h1>"},
    ])))
    .unwrap();
    assert_eq!(p.title, "Landing page");
    // Bidi and line breaks can't make the title read as something else.
    assert_eq!(p.conversation_title, "Build a landing page");
    assert_eq!(
        p.files.iter().map(|f| f.name.as_str()).collect::<Vec<_>>(),
        ["passwd", "index.html"]
    );
    assert_eq!(p.files[0].renamed_from.as_deref(), Some("../../etc/passwd"));
    assert_eq!(p.files[1].renamed_from, None);

    let bad: Vec<Vec<u8>> = vec![
        b"not json".to_vec(),
        b"[]".to_vec(),
        serde_json::to_vec(&serde_json::json!({"version": 2, "title": "", "conversationTitle": "", "summary": "", "transcript": "", "files": []})).unwrap(),
        serde_json::to_vec(&serde_json::json!({"version": 1, "title": 5, "conversationTitle": "", "summary": "", "transcript": "", "files": []})).unwrap(),
        serde_json::to_vec(&serde_json::json!({"version": 1, "title": "", "conversationTitle": "", "summary": "", "transcript": "", "files": [{"name": "a"}]})).unwrap(),
        serde_json::to_vec(&serde_json::json!({"version": 1, "title": "", "conversationTitle": "", "summary": "", "transcript": "", "files": [{"name": "a", "content": 1}]})).unwrap(),
        serde_json::to_vec(&serde_json::json!({"version": 1, "title": "", "conversationTitle": "", "summary": "", "files": []})).unwrap(),
        payload_json(serde_json::Value::Array(
            (0..=MAX_FILES).map(|i| serde_json::json!({"name": format!("f{i}"), "content": ""})).collect(),
        )),
        vec![b' '; MAX_BODY + 1],
    ];
    for body in &bad {
        assert!(
            parse_payload(body).is_err(),
            "{}",
            String::from_utf8_lossy(&body[..body.len().min(80)])
        );
    }
    // An empty title falls back to the conversation's.
    let mut v: serde_json::Value =
        serde_json::from_slice(&payload_json(serde_json::json!([]))).unwrap();
    v["title"] = "  ".into();
    let p = parse_payload(&serde_json::to_vec(&v).unwrap()).unwrap();
    assert_eq!(p.title, "Build a landing page");
}

#[test]
fn payload_from_is_optional_and_checked() {
    let base = |from: Option<serde_json::Value>| {
        let mut v: serde_json::Value =
            serde_json::from_slice(&payload_json(serde_json::json!([]))).unwrap();
        if let Some(f) = from {
            v["from"] = f;
        }
        serde_json::to_vec(&v).unwrap()
    };
    let name = |from| parse_payload(&base(from)).unwrap().from_name;
    assert_eq!(name(None), None);
    assert_eq!(name(Some(serde_json::Value::Null)), None);
    assert_eq!(name(Some(serde_json::json!({}))), None);
    assert_eq!(name(Some(serde_json::json!({"name": null}))), None);
    assert_eq!(name(Some(serde_json::json!({"name": "  \u{200b} "}))), None);
    assert_eq!(
        name(Some(serde_json::json!({"name": "Alex"}))),
        Some("Alex".into())
    );
    // Control, bidi and zero-width characters go, like in titles.
    assert_eq!(
        name(Some(
            serde_json::json!({"name": "Alex\u{202e}\n\u{200b}Doe\u{0007}"})
        )),
        Some("Alex Doe".into())
    );
    // Capped at 80 characters.
    let long = name(Some(serde_json::json!({"name": "x".repeat(500)}))).unwrap();
    assert_eq!(long.chars().count(), 80);
    // Wrong types are refused.
    for bad in [
        serde_json::json!("Alex"),
        serde_json::json!(5),
        serde_json::json!([]),
        serde_json::json!({"name": 5}),
        serde_json::json!({"name": {"x": 1}}),
    ] {
        assert!(parse_payload(&base(Some(bad.clone()))).is_err(), "{bad}");
    }
}

#[test]
fn file_names_are_made_safe() {
    let cases = [
        ("index.html", "index.html"),
        ("src/app.tsx", "app.tsx"),
        ("..\\..\\Windows\\win.ini", "win.ini"),
        ("/etc/passwd", "passwd"),
        ("C:\\x\\y.txt", "y.txt"),
        ("C:y.txt", "C_y.txt"),
        ("..", "file"),
        ("...", "file"),
        ("", "file"),
        ("a/", "file"),
        ("   ", "file"),
        ("name. . ", "name"),
        ("a\u{0}b\u{7}c.txt", "abc.txt"),
        ("evil\u{202e}txt.exe", "eviltxt.exe"),
        ("zero\u{200b}width.md", "zerowidth.md"),
        ("what?.md", "what_.md"),
        ("a<b>c:d\"e|f*g.txt", "a_b_c_d_e_f_g.txt"),
        ("CON", "_CON"),
        ("con.txt", "_con.txt"),
        ("Nul.tar.gz", "_Nul.tar.gz"),
        ("COM1", "_COM1"),
        ("lpt9.md", "_lpt9.md"),
        ("console.log", "console.log"),
        (".env", "_.env"),
        (".envrc", "_.envrc"),
        (".git", "_.git"),
        ("AGENTS.md", "_AGENTS.md"),
        ("agents.MD", "_agents.MD"),
        ("CLAUDE.md", "_CLAUDE.md"),
        ("opencode.json", "_opencode.json"),
        ("anysola.jsonc", "_anysola.jsonc"),
        ("SKILL.md", "_SKILL.md"),
        ("CHAT.md", "CHAT.md"),
        // Letters NTFS takes for `S` and `I`.
        ("AGENTſ.md", "_AGENTſ.md"),
        ("opencode.jſon", "_opencode.jſon"),
        ("claude.md", "_claude.md"),
        ("CON\u{131}", "CONı"),
        ("README.md", "README.md"),
    ];
    for (name, want) in cases {
        assert_eq!(safe_name(name), want, "{name:?}");
    }
    let long = format!("{}.tsx", "x".repeat(300));
    let capped = safe_name(&long);
    assert_eq!(capped.chars().count(), NAME_CAP);
    assert!(capped.ends_with(".tsx"));
    assert_eq!(safe_name(&"y".repeat(300)).chars().count(), NAME_CAP);
    // Bytes count too: 100 CJK characters would be 300 bytes.
    let wide = safe_name(&format!("{}.md", "字".repeat(120)));
    assert!(wide.len() <= NAME_BYTES && wide.ends_with(".md"), "{wide}");
}

#[test]
fn folder_names_come_from_the_title() {
    assert_eq!(folder_name("Build a Landing Page!"), "build-a-landing-page");
    assert_eq!(folder_name("../../etc"), "etc");
    assert_eq!(folder_name("Привет"), "chat");
    assert_eq!(folder_name(""), "chat");
    assert_eq!(folder_name("con"), "_con");
    assert!(folder_name(&"word ".repeat(40)).len() <= 48);
}

fn sample(files: &[(&str, &str)]) -> Payload {
    Payload {
        title: "T".into(),
        conversation_title: "Conv".into(),
        summary: "Two messages.".into(),
        transcript: "## You\n\nhi\n\n## Anysola\n\nhello\n".into(),
        files: files
            .iter()
            .map(|(n, c)| File {
                name: safe_name(n),
                renamed_from: None,
                content: c.to_string(),
            })
            .collect(),
        from_name: None,
    }
}

#[test]
fn a_new_folder_is_made_and_numbered_when_taken() {
    let home = tempfile::tempdir().unwrap();
    std::fs::create_dir(home.path().join("my-app")).unwrap();
    let payload = sample(&[
        ("index.html", "<p>1</p>"),
        ("index.html", "<p>2</p>"),
        ("chat.md", "x"),
    ]);
    let target = Target::New {
        parent: home.path().to_path_buf(),
        name: "My App".into(),
    };
    let planned = plan(&target, &payload, &[]).unwrap();
    assert_eq!(planned.folder, home.path().join("my-app-2"));
    assert!(planned.create);
    let written = write(&target, &payload, &[]).unwrap();
    assert_eq!(written.folder, planned.folder);
    assert_eq!(written.transcript, planned.transcript);
    assert_eq!(written.files, planned.files);
    // Two files of one name and one that clashes with the transcript (any case) are all kept.
    assert_eq!(written.files, ["index.html", "index-2.html", "chat-2.md"]);
    let read = |n: &str| std::fs::read_to_string(written.folder.join(n)).unwrap();
    assert_eq!(read("index.html"), "<p>1</p>");
    assert_eq!(read("index-2.html"), "<p>2</p>");
    assert_eq!(
        read("CHAT.md"),
        "# Conv\n\n> Two messages.\n\n## You\n\nhi\n\n## Anysola\n\nhello\n"
    );
    // The folder that was there is untouched.
    assert_eq!(
        std::fs::read_dir(home.path().join("my-app"))
            .unwrap()
            .count(),
        0
    );
}

#[test]
fn nothing_in_an_existing_folder_is_overwritten() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("CHAT.md"), "mine").unwrap();
    std::fs::write(dir.path().join("app.ts"), "mine").unwrap();
    std::fs::write(dir.path().join("app-2.ts"), "mine too").unwrap();
    let payload = sample(&[("app.ts", "theirs")]);
    let target = Target::Existing {
        folder: dir.path().to_path_buf(),
    };
    let planned = plan(&target, &payload, &[]).unwrap();
    assert_eq!(planned.transcript, "CHAT-2.md");
    assert_eq!(planned.files, ["app-3.ts"]);
    // A file that appears between the plan and the write moves the write to the next name.
    std::fs::write(dir.path().join("app-3.ts"), "raced").unwrap();
    let written = write(&target, &payload, &[]).unwrap();
    assert_eq!(written.transcript, "CHAT-2.md");
    assert_eq!(written.files, ["app-4.ts"]);
    for (name, want) in [
        ("CHAT.md", "mine"),
        ("app.ts", "mine"),
        ("app-2.ts", "mine too"),
        ("app-3.ts", "raced"),
        ("app-4.ts", "theirs"),
    ] {
        assert_eq!(
            std::fs::read_to_string(dir.path().join(name)).unwrap(),
            want,
            "{name}"
        );
    }
}

#[cfg(unix)]
#[test]
fn a_link_in_the_way_is_never_followed() {
    let dir = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    let victim = outside.path().join("victim");
    std::fs::write(&victim, "keep").unwrap();
    std::os::unix::fs::symlink(&victim, dir.path().join("a.txt")).unwrap();
    std::os::unix::fs::symlink(outside.path().join("nothing"), dir.path().join("CHAT.md")).unwrap();
    let written = write(
        &Target::Existing {
            folder: dir.path().to_path_buf(),
        },
        &sample(&[("a.txt", "x")]),
        &[],
    )
    .unwrap();
    assert_eq!(written.transcript, "CHAT-2.md");
    assert_eq!(written.files, ["a-2.txt"]);
    assert_eq!(std::fs::read_to_string(&victim).unwrap(), "keep");
    assert!(!outside.path().join("nothing").exists());
}

#[test]
fn the_apps_own_data_is_never_a_destination() {
    let home = tempfile::tempdir().unwrap();
    let data = home.path().join(".anysola");
    std::fs::create_dir_all(data.join("sub")).unwrap();
    let payload = sample(&[]);
    for target in [
        Target::Existing {
            folder: data.clone(),
        },
        Target::Existing {
            folder: data.join("sub"),
        },
        Target::New {
            parent: data.clone(),
            name: "x".into(),
        },
    ] {
        assert!(write(&target, &payload, std::slice::from_ref(&data)).is_err());
    }
    assert_eq!(std::fs::read_dir(data.join("sub")).unwrap().count(), 0);
    assert!(!data.join("x").exists());
    // Nor a project's settings folder or Git's data, whatever the case.
    for inner in [
        ".anysola/agent",
        ".OPENCODE/command",
        ".git/hooks",
        "x/.Git",
    ] {
        let dir = home.path().join(inner);
        std::fs::create_dir_all(&dir).unwrap();
        assert!(
            write(
                &Target::Existing {
                    folder: dir.clone()
                },
                &payload,
                &[]
            )
            .is_err(),
            "{inner}"
        );
        assert!(
            write(
                &Target::New {
                    parent: dir.clone(),
                    name: "x".into()
                },
                &payload,
                &[]
            )
            .is_err(),
            "{inner}"
        );
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0, "{inner}");
    }
    // Nor a folder that isn't there.
    assert!(
        write(
            &Target::Existing {
                folder: home.path().join("nope")
            },
            &payload,
            &[]
        )
        .is_err()
    );
}

#[cfg(unix)]
#[test]
fn a_failed_write_takes_back_what_it_made() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path().join("ro");
    std::fs::create_dir(&folder).unwrap();
    std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(0o555)).unwrap();
    // Root ignores the mode; nothing to prove then.
    if std::fs::write(folder.join("probe"), "").is_ok() {
        return;
    }
    let result = write(
        &Target::Existing {
            folder: folder.clone(),
        },
        &sample(&[("a", "b")]),
        &[],
    );
    assert!(result.is_err());
    assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 0);
}

/// A one-shot HTTP server: answers the first request with `response`, returns what it got.
async fn serve(response: Vec<u8>) -> (String, tokio::task::JoinHandle<String>) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let task = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut buf = vec![0; 8192];
        let n = socket.read(&mut buf).await.unwrap();
        let _ = socket.write_all(&response).await;
        let _ = socket.shutdown().await;
        String::from_utf8_lossy(&buf[..n]).into_owned()
    });
    (
        format!("http://127.0.0.1:{port}/api/chat/handoff/{TOKEN}"),
        task,
    )
}

fn http(status: &str, extra: &str, body: &[u8]) -> Vec<u8> {
    let mut out = format!(
        "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n{extra}\r\n",
        body.len()
    )
    .into_bytes();
    out.extend_from_slice(body);
    out
}

#[tokio::test]
async fn fetching_maps_each_answer() {
    let body = payload_json(serde_json::json!([{"name": "a.md", "content": "x"}]));
    let (url, task) = serve(http("200 OK", "", &body)).await;
    let payload = fetch(&url).await.unwrap();
    assert_eq!(payload.files[0].name, "a.md");
    let request = task.await.unwrap();
    // No account token or cookie goes with it.
    let lower = request.to_lowercase();
    assert!(
        !lower.contains("authorization") && !lower.contains("cookie"),
        "{request}"
    );

    for (status, extra, want) in [
        ("404 Not Found", "", FetchError::Gone),
        ("429 Too Many Requests", "", FetchError::RateLimited),
        ("503 Service Unavailable", "", FetchError::Failed(SERVER)),
        // A redirect is not followed.
        (
            "302 Found",
            "location: https://evil.com/\r\n",
            FetchError::Failed(BAD_PAYLOAD),
        ),
    ] {
        let (url, _task) = serve(http(status, extra, b"{}")).await;
        assert_eq!(fetch(&url).await.unwrap_err(), want, "{status}");
    }

    // A body over the cap, by its length or by what arrives.
    let (url, _task) = serve(http("200 OK", "", &vec![b' '; MAX_BODY + 1])).await;
    assert_eq!(fetch(&url).await.unwrap_err(), FetchError::Failed(TOO_BIG));
    let mut chunked =
        b"HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\nconnection: close\r\n\r\n".to_vec();
    let piece = vec![b' '; 1 << 20];
    for _ in 0..6 {
        chunked.extend_from_slice(format!("{:x}\r\n", piece.len()).as_bytes());
        chunked.extend_from_slice(&piece);
        chunked.extend_from_slice(b"\r\n");
    }
    chunked.extend_from_slice(b"0\r\n\r\n");
    let (url, _task) = serve(chunked).await;
    assert_eq!(fetch(&url).await.unwrap_err(), FetchError::Failed(TOO_BIG));

    // Nobody listening: offline, and worth another try.
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    drop(listener);
    let error = fetch(&format!("http://127.0.0.1:{port}/api/chat/handoff/{TOKEN}"))
        .await
        .unwrap_err();
    assert_eq!(error, FetchError::Offline);
    assert!(error.retry());
    assert!(!error.message().contains(TOKEN));
}
