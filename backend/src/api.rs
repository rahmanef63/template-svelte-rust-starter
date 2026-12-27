use axum::{Router, body::Body, http::header, response::IntoResponse, routing::get};

pub fn router() -> Router {
    Router::new().route("/health", get(health))
}

// Cargo validates this version as SemVer, so the only variable fragment is JSON-safe.
// The endpoint contains no request, tenant or runtime state.
const HEALTH: &str = concat!(
    r#"{"ok":true,"stack":"Rust + Axum","version":""#,
    env!("CARGO_PKG_VERSION"),
    r#""}"#
);

async fn health() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "application/json")],
        Body::from(HEALTH),
    )
}

#[cfg(test)]
mod tests {
    use axum::{
        body::{Body, to_bytes},
        http::{Request, StatusCode},
    };
    use serde_json::{Value, json};
    use tower::ServiceExt;

    #[tokio::test]
    async fn returns_only_build_metadata() {
        let response = super::router()
            .oneshot(Request::get("/health").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()["content-type"], "application/json");
        let body = to_bytes(response.into_body(), 1024).await.unwrap();
        let body: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(
            body,
            json!({"ok": true, "stack": "Rust + Axum", "version": env!("CARGO_PKG_VERSION")})
        );
    }

    #[tokio::test]
    async fn head_has_the_same_content_type_and_no_body() {
        let response = super::router()
            .oneshot(Request::head("/health").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()["content-type"], "application/json");
        assert!(
            to_bytes(response.into_body(), 1024)
                .await
                .unwrap()
                .is_empty()
        );
    }

    #[tokio::test]
    async fn health_remains_read_only() {
        let response = super::router()
            .oneshot(Request::post("/health").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::METHOD_NOT_ALLOWED);
    }
}
