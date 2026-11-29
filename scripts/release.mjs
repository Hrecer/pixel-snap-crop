import { execSync } from 'node:child_process'
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const confPath = resolve(root, 'src-tauri/tauri.conf.json')
const cargoPath = resolve(root, 'src-tauri/Cargo.toml')
const pkgPath = resolve(root, 'package.json')

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'))
const writeJson = (p, data) => writeFileSync(p, JSON.stringify(data, null, 2) + '\n', 'utf8')

const conf = readJson(confPath)
const current = conf.version
if (!/^\d+\.\d+\.\d+$/.test(current)) {
  console.error(`版本号格式不合法: ${current}`)
  process.exit(1)
}

/** 未指定版本时，补丁号 +1 */
function bumpPatch(v) {
  const [a, b, c] = v.split('.').map(Number)
  return `${a}.${b}.${c + 1}`
}

const arg = process.argv[2]
const next = arg && /^\d+\.\d+\.\d+$/.test(arg) ? arg : bumpPatch(current)
console.log(`版本: ${current} -> ${next}`)

// 三处版本号同步：tauri.conf.json 为唯一来源
conf.version = next
writeJson(confPath, conf)

const pkg = readJson(pkgPath)
pkg.version = next
writeJson(pkgPath, pkg)

const cargo = readFileSync(cargoPath, 'utf8')
const cargoUpdated = cargo.replace(/^version = "[^"]+"/m, `version = "${next}"`)
if (cargoUpdated === cargo && !cargo.includes(`version = "${next}"`)) {
  console.error('Cargo.toml 版本号替换失败')
  process.exit(1)
}
writeFileSync(cargoPath, cargoUpdated, 'utf8')

console.log('构建中...')
execSync('npx tauri build', { cwd: root, stdio: 'inherit' })

const built = resolve(root, 'src-tauri/target/release/pixel-snap-crop.exe')
const out = resolve(root, '..', `pixel-snap-crop-v${next}.exe`)
copyFileSync(built, out)
console.log(`\n产物: ${out}`)
