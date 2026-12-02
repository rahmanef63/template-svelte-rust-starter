use std::{env, error::Error, net::SocketAddr};

use tokio::net::TcpListener;

mod api;

#[tokio::main]
async fn main() -> Result<(), Box<dyn Error>> {
    let bind: SocketAddr = env::var("RUST_BIND")
        .unwrap_or_else(|_| "127.0.0.1:8788".into())
        .parse()?;
    let listener = TcpListener::bind(bind).await?;
    println!("Rust API listening on {}", listener.local_addr()?);
    axum::serve(listener, api::router())
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await?;
    Ok(())
}
