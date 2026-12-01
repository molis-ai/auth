pub(crate) mod model {
    include!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../contracts/unified-account/role-policy.rs"
    ));
}
mod repository;
mod routes;

pub(crate) use repository::{
    cached, load_team, remember, select_scope, team_access, team_write_guard,
};
pub(crate) use routes::{apply_etag, internal, matches, route};
