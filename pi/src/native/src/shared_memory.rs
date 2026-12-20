use memmap2::MmapOptions;
use napi::Result;
use napi_derive::napi;
use rustix::{fs, shm};
use std::io;
use uuid::Uuid;

#[napi]
pub struct SharedMemory {
    name: String,
}

#[napi]
impl SharedMemory {
    #[napi(getter)]
    pub fn name(&self) -> &str {
        &self.name
    }

    #[napi]
    pub fn discard(&mut self) {
        if !self.name.is_empty() {
            let _ = shm::unlink(self.name.as_str());
            self.name.clear();
        }
    }
}

impl Drop for SharedMemory {
    fn drop(&mut self) {
        self.discard();
    }
}

#[napi]
pub fn share_bytes(bytes: &[u8]) -> Result<SharedMemory> {
    Ok(share_with(bytes.len(), |out| out.copy_from_slice(bytes))?)
}

pub(crate) fn share_with(len: usize, write: impl FnOnce(&mut [u8])) -> io::Result<SharedMemory> {
    let id = Uuid::new_v4().simple().to_string();
    let name = format!("/pi-{}", &id[..24]);
    let fd = shm::open(
        name.as_str(),
        shm::OFlags::CREATE | shm::OFlags::EXCL | shm::OFlags::RDWR,
        fs::Mode::RUSR | fs::Mode::WUSR,
    )?;
    let object = SharedMemory { name };
    fs::ftruncate(&fd, len as u64)?;
    #[cfg(target_os = "linux")]
    fs::fallocate(&fd, fs::FallocateFlags::empty(), 0, len as u64)?;
    // The name is published only after this private write is complete.
    let mut mapping = unsafe { MmapOptions::new().len(len).map_mut(&fd)? };
    write(&mut mapping);
    Ok(object)
}
