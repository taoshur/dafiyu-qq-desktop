//! Local DSH port relay hosted in the supervisor. Only probe listeners owned
//! by the installed DSH executable. Forward raw TCP to preserve Host and WS.
use std::{
    collections::HashMap,
    io::{Error, ErrorKind},
    time::Duration,
};

use std::{net::Ipv4Addr, sync::Arc};
use tokio::{
    net::{TcpListener, TcpStream},
    sync::{oneshot, Semaphore},
    task::JoinSet,
    time::timeout,
};
use windows_sys::Win32::{
    Foundation::CloseHandle,
    NetworkManagement::IpHelper::*,
    System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
    },
};
fn executable(pid: u32) -> Option<String> {
    let mut text = vec![0u16; 32768];
    let mut size = text.len() as u32;
    // Query only; never request process VM access. The buffer lives through the call.
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() {
            return None;
        }
        let ok = QueryFullProcessImageNameW(h, 0, text.as_mut_ptr(), &mut size);
        CloseHandle(h);
        if ok == 0 {
            return None;
        }
    }
    String::from_utf16(&text[..size as usize]).ok()
}
fn candidates(expected: &str) -> Vec<u16> {
    let mut data = vec![0u32; 2048];
    for _ in 0..4 {
        let mut bytes = (data.len() * 4) as u32;
        // OWNER_PID_LISTENER is a count followed by six DWORDs per IPv4 row.
        let rc = unsafe {
            GetExtendedTcpTable(
                data.as_mut_ptr().cast(),
                &mut bytes,
                0,
                2,
                TCP_TABLE_OWNER_PID_LISTENER,
                0,
            )
        };
        if rc == 122 {
            data.resize(bytes as usize / 4 + 32, 0);
            continue;
        }
        if rc != 0 || data[0] as usize > (data.len() - 1) / 6 {
            return vec![];
        }
        let mut names = HashMap::new();
        let mut ports = HashMap::new();
        for row in data[1..].as_chunks::<6>().0.iter().take(data[0] as usize) {
            let port = u16::from_be(row[2] as u16);
            if row[1] == 0x0100007f || row[1] == 0 && !ports.contains_key(&port) {
                ports.insert(port, row[5]);
            }
        }
        let mut result: Vec<_> = ports
            .into_iter()
            .filter_map(|(port, pid)| {
                let dsh = names.entry(pid).or_insert_with(|| {
                    executable(pid).is_some_and(|p| {
                        if expected.is_empty() {
                            p.rsplit('\\').next().is_some_and(|base| {
                                base.eq_ignore_ascii_case("DeepSeek Harness.exe")
                            })
                        } else {
                            p.eq_ignore_ascii_case(expected)
                        }
                    })
                });
                (*dsh && port > 1024).then_some(port)
            })
            .collect();
        result.sort_unstable_by(|a, b| b.cmp(a));
        return result;
    }
    vec![]
}
async fn probe(port: u16) -> Option<u16> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut s = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await.ok()?;
    s.write_all(
        format!("GET / HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n").as_bytes(),
    )
    .await
    .ok()?;
    let mut data = vec![];
    s.take(65536).read_to_end(&mut data).await.ok()?;
    let reply = String::from_utf8_lossy(&data).to_ascii_lowercase();
    (reply.lines().next()?.split_whitespace().nth(1) == Some("401")
        && reply.contains("dsh web authentication required"))
    .then_some(port)
}
async fn upstream(target: u16, exe: &str, listen_port: u16) -> Option<TcpStream> {
    let port = if target != 0 {
        target
    } else {
        let path = exe.to_owned();
        let ports = tokio::task::spawn_blocking(move || candidates(&path))
            .await
            .ok()?;
        let mut port = None;
        // Never probe the relay itself when both endpoints use the same executable.
        for p in ports.into_iter().filter(|p| *p != listen_port).take(8) {
            if let Ok(Some(p)) = timeout(Duration::from_millis(600), probe(p)).await {
                port = Some(p);
                break;
            }
        }
        port?
    };
    TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await.ok()
}
pub fn local_port(base: &str, overridden: &str) -> std::io::Result<u32> {
    if !overridden.is_empty() {
        return overridden
            .parse::<u16>()
            .ok()
            .filter(|p| *p > 0)
            .map(u32::from)
            .ok_or_else(|| Error::new(ErrorKind::InvalidInput, "invalid relay port"));
    }
    let Ok(url) = url::Url::parse(base) else {
        return Ok(3080);
    };
    if url.scheme() == "http" && url.host_str() == Some("127.0.0.1") {
        if let Some(port) = url.port().filter(|p| *p >= 1024) {
            return Ok(port.into());
        }
    }
    Ok(3080)
}
pub async fn start(port: u32, target: u32, exe: String) -> std::io::Result<oneshot::Sender<()>> {
    if !(1..=65535).contains(&port) || target > 65535 || target == port {
        return Err(Error::new(ErrorKind::InvalidInput, "invalid relay port"));
    }
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port as u16)).await?;
    let (stop, mut done) = oneshot::channel::<()>();
    tokio::spawn(async move {
        let admission = Arc::new(Semaphore::new(96));
        let mut sessions = JoinSet::new();
        loop {
            tokio::select! {
            _=&mut done=>break,
            _=sessions.join_next(),if !sessions.is_empty()=>{},
            next=listener.accept()=>{
            let Ok((mut client,_))=next else{tokio::time::sleep(Duration::from_millis(250)).await;continue};
            let Ok(permit)=admission.clone().try_acquire_owned()else{continue};
            let path=exe.clone();
            sessions.spawn(async move{
            let _permit=permit;
            if let Ok(Some(mut app))=timeout(Duration::from_secs(5),upstream(target as u16,&path,port as u16)).await{
            let _=tokio::io::copy_bidirectional(&mut client,&mut app).await;
            }
            });
            }
            }
        }
    });
    Ok(stop)
}
