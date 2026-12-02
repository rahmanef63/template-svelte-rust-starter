use super::*;
use axum::{
    body::{Body, to_bytes},
    http::{Method, Request},
    response::Response,
};
use serde_json::{Value, json};
use sqlx::sqlite::SqlitePoolOptions;
use tower::ServiceExt;

const TOKEN: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

async fn fixture(token: Option<String>) -> Router {
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect("sqlite::memory:")
        .await
        .unwrap();
    sqlx::migrate!().run(&pool).await.unwrap();
    router(pool, token)
}

async fn send(
    app: &Router,
    method: Method,
    path: &str,
    owner: Option<&str>,
    token: Option<&str>,
    body: Option<Value>,
) -> Response {
    let mut request = Request::builder().method(method).uri(path);
    if let Some(owner) = owner {
        request = request.header("x-starter-identity", owner);
    }
    if let Some(token) = token {
        request = request.header("authorization", format!("Bearer {token}"));
    }
    if body.is_some() {
        request = request.header("content-type", "application/json");
    }
    let body = body.map_or_else(Body::empty, |value| Body::from(value.to_string()));
    app.clone()
        .oneshot(request.body(body).unwrap())
        .await
        .unwrap()
}

async fn json_response(response: Response) -> Value {
    let bytes = to_bytes(response.into_body(), 250_000).await.unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

#[tokio::test]
async fn health_is_available_without_private_notes() {
    let app = fixture(None).await;
    let health = send(&app, Method::GET, "/health", None, None, None).await;
    assert_eq!(health.status(), StatusCode::OK);
    assert_eq!(json_response(health).await["stack"], "Rust + Axum + SQLite");
    let notes = send(
        &app,
        Method::GET,
        "/notes",
        Some("alpha"),
        Some(TOKEN),
        None,
    )
    .await;
    assert_eq!(notes.status(), StatusCode::SERVICE_UNAVAILABLE);
}

#[tokio::test]
async fn authentication_ownership_and_crud() {
    let app = fixture(Some(TOKEN.into())).await;
    let denied = send(
        &app,
        Method::GET,
        "/notes",
        Some("alpha"),
        Some("bad"),
        None,
    )
    .await;
    assert_eq!(denied.status(), StatusCode::UNAUTHORIZED);
    let denied = send(&app, Method::GET, "/notes", None, Some(TOKEN), None).await;
    assert_eq!(denied.status(), StatusCode::UNAUTHORIZED);
    let created = send(
        &app,
        Method::POST,
        "/notes",
        Some("alpha"),
        Some(TOKEN),
        Some(json!({"body":"  first  "})),
    )
    .await;
    assert_eq!(created.status(), StatusCode::CREATED);
    let note = json_response(created).await;
    assert_eq!(note["body"], "first");
    let path = format!("/notes/{}", note["id"].as_str().unwrap());
    let other = send(&app, Method::GET, "/notes", Some("beta"), Some(TOKEN), None).await;
    assert_eq!(json_response(other).await, json!([]));
    let denied = send(
        &app,
        Method::PATCH,
        &path,
        Some("beta"),
        Some(TOKEN),
        Some(json!({"body":"wrong"})),
    )
    .await;
    assert_eq!(denied.status(), StatusCode::NOT_FOUND);
    let denied = send(&app, Method::DELETE, &path, Some("beta"), Some(TOKEN), None).await;
    assert_eq!(denied.status(), StatusCode::NOT_FOUND);
    let updated = send(
        &app,
        Method::PATCH,
        &path,
        Some("alpha"),
        Some(TOKEN),
        Some(json!({"body":"edited"})),
    )
    .await;
    assert_eq!(updated.status(), StatusCode::NO_CONTENT);
    let found = send(
        &app,
        Method::GET,
        "/notes",
        Some("alpha"),
        Some(TOKEN),
        None,
    )
    .await;
    assert_eq!(json_response(found).await[0]["body"], "edited");
    let deleted = send(
        &app,
        Method::DELETE,
        &path,
        Some("alpha"),
        Some(TOKEN),
        None,
    )
    .await;
    assert_eq!(deleted.status(), StatusCode::NO_CONTENT);
    let found = send(
        &app,
        Method::GET,
        "/notes",
        Some("alpha"),
        Some(TOKEN),
        None,
    )
    .await;
    assert_eq!(json_response(found).await, json!([]));
}

#[tokio::test]
async fn note_validation_and_account_limit() {
    let app = fixture(Some(TOKEN.into())).await;
    for body in [
        json!({"body":" "}),
        json!({"body":"😀".repeat(1001)}),
        json!({"body":"hi","owner":"beta"}),
    ] {
        let rejected = send(
            &app,
            Method::POST,
            "/notes",
            Some("alpha"),
            Some(TOKEN),
            Some(body),
        )
        .await;
        assert_eq!(rejected.status(), StatusCode::UNPROCESSABLE_ENTITY);
    }
    for _ in 0..100 {
        let created = send(
            &app,
            Method::POST,
            "/notes",
            Some("alpha"),
            Some(TOKEN),
            Some(json!({"body":"a"})),
        )
        .await;
        assert_eq!(created.status(), StatusCode::CREATED);
    }
    let rejected = send(
        &app,
        Method::POST,
        "/notes",
        Some("alpha"),
        Some(TOKEN),
        Some(json!({"body":"limit"})),
    )
    .await;
    assert_eq!(rejected.status(), StatusCode::CONFLICT);
    let unaffected = send(
        &app,
        Method::POST,
        "/notes",
        Some("beta"),
        Some(TOKEN),
        Some(json!({"body":"separate"})),
    )
    .await;
    assert_eq!(unaffected.status(), StatusCode::CREATED);
}
