#!/usr/bin/env node
// Fetch the library scores and the piano samples, which are kept out of git, from the
// deployed site on the server. Files that already exist locally are kept (tar -k), so
// this only fills in what is missing and never undoes library work not yet deployed.
//
// Usage: node scripts/fetch-assets.mjs [outDir]       (default: public)
// NBN_SSH (default aliyun_cd) and NBN_SITE_DIR (default /opt/note-by-note/site) pick the source.

import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'

const target = process.env.NBN_SSH ?? 'aliyun_cd'
const site = process.env.NBN_SITE_DIR ?? '/opt/note-by-note/site'
const out = process.argv[2] ?? 'public'
mkdirSync(out, { recursive: true })

console.log(`fetching pieces/ and samples/ from ${target}:${site} into ${out}/ (existing files are kept)`)
const remote = spawn('ssh', ['-o', 'BatchMode=yes', target, `tar -C ${site} -czf - pieces samples`], { stdio: ['ignore', 'pipe', 'inherit'] })
const local = spawn('tar', ['-xzkf', '-', '-C', out], { stdio: ['pipe', 'inherit', 'inherit'] })
remote.stdout.pipe(local.stdin)

const exit = (child) => new Promise((resolve) => child.on('close', resolve))
const [remoteCode, localCode] = await Promise.all([exit(remote), exit(local)])
if (remoteCode !== 0 || localCode !== 0) {
  console.error(`failed: ssh exited ${remoteCode}, tar exited ${localCode}`)
  process.exit(1)
}
console.log('done')
