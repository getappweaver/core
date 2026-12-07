use anyhow::{Context, Result, ensure};
use fips::{Config, Identity, Node, identity::PeerIdentity};
use jni::{
    JNIEnv,
    objects::{JClass, JString},
    sys::{jint, jstring},
};
use serde::Deserialize;
use serde_json::json;
use std::{
    fs::File,
    io::{ErrorKind, Read, Write},
    net::{Ipv6Addr, UdpSocket},
    os::fd::{AsRawFd, FromRawFd},
    sync::{
        Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering::Relaxed},
    },
    time::Duration,
};

static RUNNING: AtomicBool = AtomicBool::new(false);
static STOP: AtomicBool = AtomicBool::new(false);
static SENT: AtomicU64 = AtomicU64::new(0);
static RECEIVED: AtomicU64 = AtomicU64::new(0);
static STATE: Mutex<String> = Mutex::new(String::new());

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Settings {
    secret: String,
    desktop: String,
    transit: String,
    endpoint: String,
    mode: String,
}

fn set_state(value: impl Into<String>) {
    *STATE.lock().unwrap_or_else(|err| err.into_inner()) = value.into();
}

fn response(env: &mut JNIEnv, result: Result<String>) -> jstring {
    let value = result.unwrap_or_else(|err| json!({"error": format!("{err:#}")}).to_string());
    env.new_string(value)
        .map_or(std::ptr::null_mut(), JString::into_raw)
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_org_appweaver_probe_NativeFips_identity(
    mut env: JNIEnv,
    _: JClass,
    secret: JString,
    desktop: JString,
) -> jstring {
    let result = (|| {
        let secret: String = env.get_string(&secret)?.into();
        let desktop: String = env.get_string(&desktop)?.into();
        let identity = if secret.is_empty() {
            Identity::generate()
        } else {
            Identity::from_secret_str(&secret).context("Invalid probe identity")?
        };
        let remote = if desktop.is_empty() {
            None
        } else {
            let peer = PeerIdentity::from_npub(&desktop).context("Invalid desktop npub")?;
            ensure!(
                peer.pubkey() != identity.pubkey(),
                "Desktop and phone must have distinct keys"
            );
            Some(peer.address().to_string())
        };
        Ok(
            json!({"secret":hex::encode(identity.keypair().secret_bytes()),
            "npub":identity.npub(), "address":identity.address().to_string(), "remote":remote})
            .to_string(),
        )
    })();
    response(&mut env, result)
}

fn start(fd: jint, settings: Settings) -> Result<String> {
    let identity = Identity::from_secret_str(&settings.secret)
        .map_err(|_| anyhow::anyhow!("Invalid probe identity"))?;
    let desktop = PeerIdentity::from_npub(&settings.desktop).context("Invalid desktop npub")?;
    ensure!(
        desktop.pubkey() != identity.pubkey(),
        "Desktop and phone must have distinct keys"
    );
    let rendezvous = settings.mode == "nostr";
    let tcp = settings.mode == "tcp";
    let transit_mode = tcp || settings.mode == "mesh-udp";
    ensure!(
        rendezvous || transit_mode || settings.mode == "lan",
        "Unknown probe mode"
    );
    let peer = if transit_mode {
        let transit = PeerIdentity::from_npub(&settings.transit).context("Invalid transit npub")?;
        ensure!(
            transit.pubkey() != desktop.pubkey() && transit.pubkey() != identity.pubkey(),
            "Expected a separate transit peer"
        );
        transit
    } else {
        desktop
    };
    let endpoint = if rendezvous {
        "nat"
    } else {
        let (host, port) = settings
            .endpoint
            .rsplit_once(':')
            .context("Expected host:port")?;
        ensure!(
            !host.is_empty() && !host.contains(char::is_whitespace) && port.parse::<u16>()? != 0,
            "Invalid endpoint"
        );
        &settings.endpoint
    };
    let transport = if tcp { "tcp" } else { "udp" };
    let transport_config = if tcp {
        json!({"tcp":{}})
    } else {
        json!({"udp":{"bind_addr":"0.0.0.0:0","advertise_on_nostr":rendezvous,"public":false}})
    };
    let config: Config = serde_yaml::from_str(&json!({
        "node": { "identity":{"nsec":settings.secret}, "leaf_only":true, "control":{"enabled":false},
            "rendezvous":{"nostr":{"enabled":rendezvous,"advertise":rendezvous,"policy":"configured_only"}} },
        "tun":{"enabled":true,"mtu":1280},
        "dns":{"enabled":true,"bind_addr":"127.0.0.1","port":0},
        "transports":transport_config,
        "peers":[{"npub":peer.npub(),"addresses":[{"transport":transport,"addr":endpoint}],"via_nostr":rendezvous,
            "connect_policy":"auto_connect","auto_reconnect":true}]
    }).to_string())?;
    let mut node =
        Node::new(config).map_err(|_| anyhow::anyhow!("Invalid FIPS node configuration"))?;
    let local = identity.address().to_ipv6();
    let remote = desktop.address().to_ipv6();
    // Duplicate before returning so the caller can close its ParcelFileDescriptor.
    let fd = unsafe { libc::fcntl(fd, libc::F_DUPFD_CLOEXEC, 0) };
    ensure!(fd >= 0, "Could not duplicate TUN fd");
    let tun = unsafe { File::from_raw_fd(fd) };
    // dup shares the file status flags; enforce nonblocking I/O before the pump starts.
    let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
    if flags < 0 || unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0 {
        return Err(std::io::Error::last_os_error()).context("Set TUN nonblocking");
    }
    ensure!(
        !RUNNING.swap(true, Relaxed),
        "The previous tunnel is still running"
    );
    STOP.store(false, Relaxed);
    SENT.store(0, Relaxed);
    RECEIVED.store(0, Relaxed);
    set_state("Starting mesh");
    let job = std::thread::Builder::new()
        .name("fips-node".into())
        .spawn(move || {
            let result =
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| -> Result<()> {
                    let runtime = tokio::runtime::Builder::new_multi_thread()
                        .worker_threads(2)
                        .enable_all()
                        .build()?;
                    let (outbound, inbound) = node.enable_app_owned_tun();
                    let result = runtime.block_on(async {
                        tokio::time::timeout(Duration::from_secs(8), node.start())
                            .await
                            .context("FIPS startup timed out")?
                            .context("Start FIPS")?;
                        let dns = node.dns_local_addr();
                        let pump = std::thread::spawn(move || {
                            // Resolving the npub through FIPS seeds its identity cache for the multi-hop route.
                            let result = (|| {
                                if transit_mode {
                                    warm_identity(
                                        dns.context("FIPS DNS did not start")?,
                                        &desktop.npub(),
                                    )?;
                                }
                                if !STOP.load(Relaxed) {
                                    set_state(format!(
                                        "{transport} node running; use Probe to check reachability"
                                    ));
                                }
                                pump_tun(tun, local, remote, outbound, inbound)
                            })();
                            STOP.store(true, Relaxed);
                            result
                        });
                        let served = tokio::select! {
                            result = node.run_rx_loop_with_shutdown(wait_for_stop()) => {
                                result.context("Serve FIPS")
                            }
                            _ = async {
                                wait_for_stop().await;
                                tokio::time::sleep(Duration::from_secs(4)).await;
                            } => Err(anyhow::anyhow!("FIPS receive loop did not drain in time")),
                        };
                        STOP.store(true, Relaxed);
                        let teardown =
                            tokio::time::timeout(Duration::from_secs(2), node.finish_shutdown())
                                .await
                                .context("FIPS teardown timed out");
                        pump.join()
                            .map_err(|_| anyhow::anyhow!("TUN pump panicked"))??;
                        served?;
                        teardown
                    });
                    runtime.shutdown_timeout(Duration::from_secs(1));
                    result
                }));
            set_state(match result {
                Ok(Ok(())) => "Stopped".into(),
                Ok(Err(err)) => format!("Error: {err:#}"),
                Err(_) => "Error: FIPS worker panicked".into(),
            });
            RUNNING.store(false, Relaxed);
        });
    if let Err(err) = job {
        RUNNING.store(false, Relaxed);
        return Err(err.into());
    }
    Ok("{}".into())
}

async fn wait_for_stop() {
    while !STOP.load(Relaxed) {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

fn warm_identity(address: std::net::SocketAddr, npub: &str) -> Result<()> {
    let socket = UdpSocket::bind("127.0.0.1:0")?;
    socket.connect(address)?;
    socket.set_read_timeout(Some(Duration::from_secs(2)))?;
    let mut query = vec![0x42, 0x01, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0];
    query.push(npub.len().try_into()?);
    query.extend_from_slice(npub.as_bytes());
    query.extend_from_slice(b"\x04fips\x00\x00\x1c\x00\x01"); // AAAA, IN
    socket.send(&query)?;
    let mut answer = [0; 512];
    let n = socket
        .recv(&mut answer)
        .context("Resolve desktop identity in FIPS")?;
    ensure!(
        n >= 12 && answer[..2] == query[..2] && answer[3] & 0x0f == 0 && answer[6..8] != [0, 0],
        "FIPS did not resolve desktop identity"
    );
    Ok(())
}

fn matches(packet: &[u8], from: Ipv6Addr, to: Ipv6Addr) -> bool {
    packet.len() >= 40
        && packet[0] >> 4 == 6
        && packet[8..24] == from.octets()
        && packet[24..40] == to.octets()
}

fn pump_tun(
    mut tun: File,
    local: Ipv6Addr,
    remote: Ipv6Addr,
    outbound: tokio::sync::mpsc::Sender<Vec<u8>>,
    inbound: std::sync::mpsc::Receiver<Vec<u8>>,
) -> Result<()> {
    let mut packet = [0; 1280];
    let mut poll = libc::pollfd {
        fd: tun.as_raw_fd(),
        events: libc::POLLIN,
        revents: 0,
    };
    while !STOP.load(Relaxed) {
        // Android's TUN is non-blocking. Cap each batch to keep both directions moving.
        for packet in inbound.try_iter().take(32) {
            if matches(&packet, remote, local) {
                match tun.write(&packet) {
                    Ok(n) if n == packet.len() => {
                        RECEIVED.fetch_add(1, Relaxed);
                    }
                    Ok(_) => anyhow::bail!("Partial TUN packet write"),
                    Err(err)
                        if matches!(err.kind(), ErrorKind::WouldBlock | ErrorKind::Interrupted) => {
                    }
                    Err(err) => return Err(err.into()),
                }
            }
        }
        let ready = unsafe { libc::poll(&mut poll, 1, 10) };
        if ready < 0 {
            let error = std::io::Error::last_os_error();
            if error.kind() == ErrorKind::Interrupted {
                continue;
            }
            return Err(error.into());
        }
        ensure!(
            poll.revents & (libc::POLLERR | libc::POLLHUP | libc::POLLNVAL) == 0,
            "TUN closed"
        );
        if poll.revents & libc::POLLIN == 0 {
            continue;
        }
        for _ in 0..32 {
            match tun.read(&mut packet) {
                Ok(0) => return Ok(()),
                Ok(n) if matches(&packet[..n], local, remote) => {
                    // Small probe requests use a conservative MSS across the transit path.
                    fips::upper::tcp_mss::clamp_tcp_mss(&mut packet[..n], 1100);
                    if outbound.try_send(packet[..n].to_vec()).is_ok() {
                        SENT.fetch_add(1, Relaxed);
                    }
                }
                Ok(_) => {}
                Err(err)
                    if matches!(err.kind(), ErrorKind::WouldBlock | ErrorKind::Interrupted) =>
                {
                    break;
                }
                Err(err) => return Err(err.into()),
            }
        }
    }
    Ok(())
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_org_appweaver_probe_NativeFips_start(
    mut env: JNIEnv,
    _: JClass,
    fd: jint,
    settings: JString,
) -> jstring {
    let result = (|| {
        let settings: String = env.get_string(&settings)?.into();
        let settings = serde_json::from_str(&settings).context("Invalid probe settings")?;
        start(fd, settings)
    })();
    response(&mut env, result)
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_org_appweaver_probe_NativeFips_stop(_: JNIEnv, _: JClass) {
    STOP.store(true, Relaxed);
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_org_appweaver_probe_NativeFips_status(
    mut env: JNIEnv,
    _: JClass,
) -> jstring {
    let state = STATE.lock().unwrap_or_else(|err| err.into_inner());
    response(
        &mut env,
        Ok(json!({"state":&*state,"running":RUNNING.load(Relaxed),
        "sent":SENT.load(Relaxed),"received":RECEIVED.load(Relaxed)})
        .to_string()),
    )
}
