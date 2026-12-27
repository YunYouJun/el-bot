import { createConnection } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'

// Fixed entry point for the self-hosted DSH container. No shell or dynamic target.
const socket = createConnection(join(homedir(), '.dsh/profiles/cloud/el-bot-qq/dispatch.sock'))
socket.on('error', () => {
  process.exitCode = 1
})
socket.on('close', () => process.stdin.destroy())
process.stdin.on('error', () => socket.destroy())
process.stdout.on('error', () => socket.destroy())
process.stdin.pipe(socket).pipe(process.stdout)
