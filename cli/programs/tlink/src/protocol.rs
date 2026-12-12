use std::num::NonZeroU32;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use url::Url;
use uuid::Uuid;

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Origin {
    Rex { endpoint: String, block: String },
    Kitty { instance: String, window: u64 },
    Local,
}

#[derive(Debug, Clone, Serialize)]
pub struct OpenFile {
    pub(crate) path: PathBuf,
    pub(crate) cwd: PathBuf,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) line: Option<NonZeroU32>,
}

impl OpenFile {
    pub fn new(path: impl AsRef<Path>, cwd: PathBuf, line: Option<NonZeroU32>) -> Result<Self> {
        ensure!(cwd.is_absolute(), "cwd must be absolute");
        let path = path.as_ref();
        ensure!(!path.as_os_str().is_empty(), "empty file path");
        let path = cwd.join(path);
        for value in [&path, &cwd] {
            ensure!(
                !value
                    .to_str()
                    .context("non-UTF-8 file path")?
                    .contains('\0'),
                "NUL in path"
            );
        }
        Ok(Self { path, cwd, line })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn cwd(&self) -> &Path {
        &self.cwd
    }

    pub fn line(&self) -> Option<NonZeroU32> {
        self.line
    }
}

#[derive(Debug, Clone)]
pub struct Event {
    pub receiver: Uuid,
    pub(crate) token: String,
}

impl Event {
    pub fn new(receiver: Uuid, token: impl Into<String>) -> Result<Self> {
        let token = token.into();
        ensure!(
            (1..=256).contains(&token.len())
                && !matches!(token.as_str(), "." | "..")
                && token
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"_.~-".contains(&c)),
            "invalid event token"
        );
        Ok(Self { receiver, token })
    }

    pub fn token(&self) -> &str {
        &self.token
    }
}

#[derive(Debug)]
pub enum Action {
    OpenFile(OpenFile),
    Event(Event),
    Surface { session: Uuid, surface: Uuid },
}

impl Action {
    /// Parses the hyphenated UUIDs used by the Pi Surface CLI and URL.
    pub fn surface(session: &str, surface: &str) -> Result<Self> {
        fn parse_id(value: &str) -> Result<Uuid> {
            ensure!(value.len() == 36, "expected a hyphenated UUID");
            Ok(Uuid::parse_str(value)?)
        }
        Ok(Self::Surface {
            session: parse_id(session).context("invalid Pi session ID")?,
            surface: parse_id(surface).context("invalid surface ID")?,
        })
    }
}

#[derive(Debug)]
pub struct Link {
    pub origin: Origin,
    pub action: Action,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Query {
    origin: String,
    endpoint: Option<String>,
    block: Option<String>,
    instance: Option<String>,
    window: Option<u64>,
    path: Option<PathBuf>,
    cwd: Option<PathBuf>,
    line: Option<NonZeroU32>,
    session: Option<String>,
}

impl Origin {
    pub(crate) fn kitty(instance: String, window: u64) -> Result<Self> {
        ensure!(
            !instance.is_empty() && instance.bytes().all(|b| b.is_ascii_hexdigit()) && window > 0,
            "invalid Kitty address"
        );
        Ok(Self::Kitty { instance, window })
    }

    pub(crate) fn rex(endpoint: String, block: String) -> Result<Self> {
        ensure!(!endpoint.is_empty(), "missing Rex endpoint");
        let id = block
            .strip_prefix("block:")
            .context("expected Rex block ID")?;
        ensure!(
            Uuid::parse_str(id)?.to_string() == id,
            "expected full Rex block ID"
        );
        Ok(Self::Rex { endpoint, block })
    }

    fn check_surface_origin(&self) -> Result<()> {
        ensure!(
            matches!(self, Self::Local | Self::Rex { .. }),
            "surface requires a Rex or local origin"
        );
        Ok(())
    }

    fn url(&self, prefix: &str) -> Url {
        let mut url = Url::parse(prefix).expect("static tlink prefix");
        let mut query = url.query_pairs_mut();
        match self {
            Self::Local => query.append_pair("origin", "local"),
            Self::Rex { endpoint, block } => query
                .append_pair("origin", "rex")
                .append_pair("endpoint", endpoint)
                .append_pair("block", block),
            Self::Kitty { instance, window } => query
                .append_pair("origin", "kitty")
                .append_pair("instance", instance)
                .append_pair("window", &window.to_string()),
        };
        drop(query);
        url
    }

    pub fn file_url(&self) -> Url {
        self.url("tlink://file/open")
    }

    pub(crate) fn event_url(&self, receiver: Uuid, token: &str) -> Url {
        let mut url = self.url("tlink://event");
        url.path_segments_mut()
            .unwrap()
            .extend([&receiver.simple().to_string(), token]);
        url
    }
}

impl Link {
    pub fn parse(input: &str) -> Result<Self> {
        let url = Url::parse(input)?;
        ensure!(
            url.scheme() == "tlink"
                && url.port().is_none()
                && url.username().is_empty()
                && url.password().is_none()
                && url.fragment().is_none(),
            "expected a tlink URL"
        );
        let q: Query = serde_urlencoded::from_str(url.query().context("missing link origin")?)?;
        let origin = match (q.origin.as_str(), q.endpoint, q.block, q.instance, q.window) {
            ("local", None, None, None, None) => Origin::Local,
            ("rex", Some(endpoint), Some(block), None, None) => Origin::rex(endpoint, block)?,
            ("kitty", None, None, Some(instance), Some(window)) => Origin::kitty(instance, window)?,
            _ => bail!("invalid link origin"),
        };
        if url.host_str() != Some("file") {
            ensure!(
                q.path.is_none() && q.cwd.is_none() && q.line.is_none(),
                "unexpected file arguments"
            );
        }
        if url.host_str() != Some("surface") {
            ensure!(q.session.is_none(), "unexpected session argument");
        }
        let action = match (url.host_str(), url.path()) {
            (Some("file"), "/open") => {
                let path = q.path.context("missing path")?;
                ensure!(path.is_absolute(), "expected an absolute file path");
                Action::OpenFile(OpenFile::new(path, q.cwd.context("missing cwd")?, q.line)?)
            }
            (Some("event"), path) => {
                let (receiver, token) = path
                    .strip_prefix('/')
                    .and_then(|p| p.split_once('/'))
                    .context("expected receiver and token")?;
                ensure!(
                    receiver.len() == 32 && receiver.bytes().all(|b| b.is_ascii_hexdigit()),
                    "expected a 32-digit receiver ID"
                );
                Action::Event(Event::new(receiver.parse()?, token)?)
            }
            (Some("surface"), _) => {
                origin.check_surface_origin()?;
                // Check the original path before URL normalization can remove dot segments.
                let (surface, _) = input
                    .strip_prefix("tlink://surface/")
                    .and_then(|s| s.split_once('?'))
                    .context("expected a surface ID")?;
                Action::surface(&q.session.context("missing Pi session ID")?, surface)?
            }
            _ => bail!("unknown tlink action"),
        };
        Ok(Self { origin, action })
    }

    pub fn to_url(&self) -> Result<Url> {
        match &self.action {
            Action::OpenFile(file) => {
                let mut url = self.origin.file_url();
                url.query_pairs_mut()
                    .append_pair("cwd", file.cwd.to_str().context("non-UTF-8 cwd")?)
                    .append_pair("path", file.path.to_str().context("non-UTF-8 path")?);
                if let Some(line) = file.line {
                    url.query_pairs_mut().append_pair("line", &line.to_string());
                }
                Ok(url)
            }
            Action::Event(event) => Ok(self.origin.event_url(event.receiver, &event.token)),
            Action::Surface { session, surface } => {
                self.origin.check_surface_origin()?;
                let mut url = self.origin.url("tlink://surface");
                url.set_path(&surface.to_string());
                url.query_pairs_mut()
                    .append_pair("session", &session.to_string());
                Ok(url)
            }
        }
    }

    pub fn hyperlink(&self, label: &str) -> Result<String> {
        let label = label.replace(char::is_control, " ");
        Ok(format!(
            "\x1b]8;;{}\x1b\\{label}\x1b]8;;\x1b\\",
            self.to_url()?
        ))
    }
}
