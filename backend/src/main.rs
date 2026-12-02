use std::{env, error::Error, net::SocketAddr, path::Path};

use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions};
use tokio::net::TcpListener;

mod api;

#[tokio::main]
async fn main() -> Result<(), Box<dyn Error>> {
    let bind: SocketAddr = env::var("RUST_BIND")
        .unwrap_or_else(|_| "127.0.0.1:8788".into())
        .parse()?;
    let database = env::var("RUST_DB_PATH").unwrap_or_else(|_| "data/starter.sqlite3".into());
    let path = Path::new(&database);
    if let Some(parent) = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
    {
        std::fs::create_dir_all(parent)?;
    }
    let pool = SqlitePoolOptions::new()
        .max_connections(4)
        .connect_with(
            SqliteConnectOptions::new()
                .filename(path)
                .create_if_missing(true)
                .journal_mode(SqliteJournalMode::Wal),
        )
        .await?;
    sqlx::migrate!().run(&pool).await?;
    let token = env::var("RUST_API_TOKEN").ok().filter(|s| !s.is_empty());
    if token
        .as_deref()
        .is_some_and(|token| !api::valid_token(token))
    {
        return Err("RUST_API_TOKEN must be 43 base64url characters".into());
    }
    let listener = TcpListener::bind(bind).await?;
    println!("Rust API listening on {}", listener.local_addr()?);
    axum::serve(listener, api::router(pool, token))
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await?;
    Ok(())
}
