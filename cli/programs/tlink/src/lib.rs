//! Emit OSC 8 resource links with [`Link`] or receive application events with [`Receiver`].

mod handlers;
mod protocol;
mod receiver;
mod terminal;
mod transport;

pub use handlers::{dispatch, open};
pub use protocol::{Action, Event, Link, OpenFile, Origin};
pub use receiver::Receiver;
pub use terminal::{rex_client, rex_host};
