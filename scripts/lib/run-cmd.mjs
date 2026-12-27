// Shared synchronous command runner for scripts/.
// Forwards `shell` explicitly: callers running npm.cmd on Windows need it.
import { spawnSync } from 'node:child_process'

/**
 * Run a command synchronously with utf8 stdio and inherited env + options.env.
 * Throws only on spawn errors (ENOENT / EINVAL); non-zero exits come back as status.
 */
export function runCommand(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd || process.cwd(),
    env: { ...process.env, ...options.env },
    encoding: options.encoding || 'utf8',
    stdio: options.stdio || ['ignore', 'pipe', 'pipe'],
    timeout: options.timeout || 600000,
    windowsHide: true,
    shell: options.shell,
  })
  if (result.error) throw result.error
  return result
}
