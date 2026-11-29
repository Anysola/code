//! `tauri::async_runtime`: one multi-thread tokio runtime for the whole process.

use std::future::Future;
use std::pin::Pin;
use std::sync::OnceLock;
use std::task::{Context, Poll};

use tokio::runtime::Runtime;

pub fn runtime() -> &'static Runtime {
    static RUNTIME: OnceLock<Runtime> = OnceLock::new();
    RUNTIME.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .thread_name("anysola-host")
            .build()
            .expect("the async runtime failed to start")
    })
}

/// A task of the runtime; awaiting it gives the task's value, or why it didn't finish.
pub struct JoinHandle<T>(tokio::task::JoinHandle<T>);

impl<T> JoinHandle<T> {
    pub fn inner(&self) -> &tokio::task::JoinHandle<T> {
        &self.0
    }

    pub fn abort(&self) {
        self.0.abort();
    }
}

impl<T> Future for JoinHandle<T> {
    type Output = Result<T, tokio::task::JoinError>;

    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        Pin::new(&mut self.0).poll(cx)
    }
}

pub fn spawn<F>(future: F) -> JoinHandle<F::Output>
where
    F: Future + Send + 'static,
    F::Output: Send + 'static,
{
    // The task works for the client whose invoke started it.
    let client = crate::host::current_client();
    JoinHandle(runtime().spawn(crate::host::scoped(client, future)))
}

pub fn spawn_blocking<F, R>(work: F) -> JoinHandle<R>
where
    F: FnOnce() -> R + Send + 'static,
    R: Send + 'static,
{
    let client = crate::host::current_client();
    JoinHandle(runtime().spawn_blocking(move || crate::host::with_client(client, work)))
}

/// Blocks the calling thread (not a runtime worker) until `future` is done.
pub fn block_on<F: Future>(future: F) -> F::Output {
    runtime().handle().block_on(future)
}
