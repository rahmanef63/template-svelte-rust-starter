use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, FromRequestParts, Path, State},
    http::{StatusCode, header, request::Parts},
    routing::get,
};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use subtle::ConstantTimeEq;

#[derive(Clone)]
struct AppState {
    pool: SqlitePool,
    token: Option<String>,
}

pub fn router(pool: SqlitePool, token: Option<String>) -> Router {
    Router::new()
        .route("/health", get(health))
        .route("/notes", get(list).post(create))
        .route("/notes/{id}", axum::routing::patch(update).delete(remove))
        .layer(DefaultBodyLimit::max(16_384))
        .with_state(AppState { pool, token })
}

fn base64url_character(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-'
}

pub fn valid_token(token: &str) -> bool {
    token.len() == 43 && token.bytes().all(base64url_character)
}

struct Owner(String);

impl FromRequestParts<AppState> for Owner {
    type Rejection = StatusCode;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, StatusCode> {
        let expected = state
            .token
            .as_deref()
            .ok_or(StatusCode::SERVICE_UNAVAILABLE)?;
        let actual = parts
            .headers
            .get(header::AUTHORIZATION)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.strip_prefix("Bearer "))
            .filter(|value| valid_token(value))
            .ok_or(StatusCode::UNAUTHORIZED)?;
        if !bool::from(actual.as_bytes().ct_eq(expected.as_bytes())) {
            return Err(StatusCode::UNAUTHORIZED);
        }
        let owner = parts
            .headers
            .get("x-starter-identity")
            .and_then(|value| value.to_str().ok())
            .filter(|value| {
                !value.is_empty() && value.len() <= 1024 && value.bytes().all(base64url_character)
            })
            .ok_or(StatusCode::UNAUTHORIZED)?;
        Ok(Self(owner.into()))
    }
}

#[derive(Serialize)]
struct Health {
    ok: bool,
    stack: &'static str,
    version: &'static str,
}

async fn health(State(state): State<AppState>) -> Result<Json<Health>, StatusCode> {
    sqlx::query("SELECT 1")
        .execute(&state.pool)
        .await
        .map_err(database_error)?;
    Ok(Json(Health {
        ok: true,
        stack: "Rust + Axum + SQLite",
        version: env!("CARGO_PKG_VERSION"),
    }))
}

#[derive(Serialize)]
struct Note {
    id: String,
    body: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NoteInput {
    body: String,
}

impl NoteInput {
    fn checked(&self) -> Result<&str, StatusCode> {
        let body = self.body.trim();
        if body.is_empty() || body.contains('\0') || body.encode_utf16().count() > 2000 {
            return Err(StatusCode::UNPROCESSABLE_ENTITY);
        }
        Ok(body)
    }
}

fn database_error(_error: sqlx::Error) -> StatusCode {
    StatusCode::INTERNAL_SERVER_ERROR
}

async fn list(
    State(state): State<AppState>,
    Owner(owner): Owner,
) -> Result<Json<Vec<Note>>, StatusCode> {
    let rows = sqlx::query_as::<_, (i64, String)>(
        "SELECT id, body FROM notes WHERE owner = ? ORDER BY id DESC LIMIT 100",
    )
    .bind(owner)
    .fetch_all(&state.pool)
    .await
    .map_err(database_error)?;
    Ok(Json(
        rows.into_iter()
            .map(|(id, body)| Note {
                id: id.to_string(),
                body,
            })
            .collect(),
    ))
}

async fn create(
    State(state): State<AppState>,
    Owner(owner): Owner,
    Json(input): Json<NoteInput>,
) -> Result<(StatusCode, Json<Note>), StatusCode> {
    let body = input.checked()?;
    // Keep the account limit and insertion in one SQLite write statement.
    let id = sqlx::query_scalar::<_, i64>(
        "INSERT INTO notes (owner, body)
         SELECT ?1, ?2 WHERE (SELECT count(*) FROM notes WHERE owner = ?1) < 100
         RETURNING id",
    )
    .bind(owner)
    .bind(body)
    .fetch_optional(&state.pool)
    .await
    .map_err(database_error)?
    .ok_or(StatusCode::CONFLICT)?;
    Ok((
        StatusCode::CREATED,
        Json(Note {
            id: id.to_string(),
            body: body.into(),
        }),
    ))
}

async fn update(
    State(state): State<AppState>,
    Owner(owner): Owner,
    Path(id): Path<i64>,
    Json(input): Json<NoteInput>,
) -> Result<StatusCode, StatusCode> {
    let result = sqlx::query("UPDATE notes SET body = ? WHERE id = ? AND owner = ?")
        .bind(input.checked()?)
        .bind(id)
        .bind(owner)
        .execute(&state.pool)
        .await
        .map_err(database_error)?;
    if result.rows_affected() == 0 {
        return Err(StatusCode::NOT_FOUND);
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn remove(
    State(state): State<AppState>,
    Owner(owner): Owner,
    Path(id): Path<i64>,
) -> Result<StatusCode, StatusCode> {
    let result = sqlx::query("DELETE FROM notes WHERE id = ? AND owner = ?")
        .bind(id)
        .bind(owner)
        .execute(&state.pool)
        .await
        .map_err(database_error)?;
    if result.rows_affected() == 0 {
        return Err(StatusCode::NOT_FOUND);
    }
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests;
