// `sail serve --workers`: how the CLI knows it was started as one of the workers (cluster.ts). Imports nothing, so the
// CLI's entry can ask before it loads any command

/** Set in a worker's environment by the primary: the CLI then runs the worker, not a command */
export const SERVE_WORKER_ENV = 'SAIL_SERVE_WORKER'

/** Whether this process is a worker `sail serve --workers` forked (an IPC channel to its primary, the variable set) */
export const isServeWorker = () => process.env[SERVE_WORKER_ENV] === '1' && typeof process.send === 'function'
