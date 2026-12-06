const fs = require('fs');
const path = require('path');

function fail(message, status = 500, details = {}) { return Object.assign(new Error(message), { status, ...details }); }

// The shared identity stays in place until both generated files are complete.
// Backups live alongside the staging pair until installation or rollback ends.
function generateKeyPair({ home, email, force = false }, { io = fs, run } = {}) {
  if (typeof email !== 'string' || !email || email.length > 320 || /[\0\r\n]/.test(email)) throw fail('Invalid email', 400);
  if (typeof force !== 'boolean') throw fail('force must be a boolean', 400);
  const sshDirectory = path.join(home, '.ssh');
  try { io.mkdirSync(sshDirectory, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  const directoryStat = io.lstatSync(sshDirectory);
  if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink() || (directoryStat.mode & 0o022)) throw fail('SSH directory must be a real directory without group or public write access', 403);
  const targets = [path.join(sshDirectory, 'id_ed25519'), path.join(sshDirectory, 'id_ed25519.pub')];
  const present = targets.map(filename => {
    try {
      const stat = io.lstatSync(filename);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw fail('SSH key destinations must be regular files without links', 409);
      return stat;
    } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  });
  if (present.some(Boolean) && !force) throw fail('SSH key already exists. Confirm replacement to generate a new pair.', 409);
  const staging = io.mkdtempSync(path.join(sshDirectory, '.panel-key-'));
  const generated = path.join(staging, 'generated');
  const backups = targets.map((filename, index) => path.join(staging, `original-${index}`));
  const installed = [];
  let preserveRecovery = false;
  try {
    try { run('ssh-keygen', ['-t', 'ed25519', '-C', email, '-f', generated, '-N', ''], { timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch { throw fail('Key generation failed; existing SSH keys were retained'); }
    for (const filename of [generated, `${generated}.pub`]) {
      const stat = io.lstatSync(filename);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size === 0) throw fail('Generated key pair is incomplete; existing SSH keys were retained');
    }
    io.chmodSync(generated, 0o600);
    io.chmodSync(`${generated}.pub`, 0o644);
    for (let index = 0; index < targets.length; index++) {
      const metadata = present[index] || directoryStat;
      io.chownSync(index ? `${generated}.pub` : generated, metadata.uid, metadata.gid);
    }
    const publicKey = io.readFileSync(`${generated}.pub`, 'utf8').trim();
    if (!/^ssh-ed25519\s+[A-Za-z0-9+/=]+(?:\s|$)/.test(publicKey)) throw fail('Generated public key is invalid; existing SSH keys were retained');
    // Backup failures occur before either live destination is replaced.
    for (let index = 0; index < targets.length; index++) if (present[index]) {
      io.copyFileSync(targets[index], backups[index], fs.constants.COPYFILE_EXCL);
      io.chownSync(backups[index], present[index].uid, present[index].gid);
      io.chmodSync(backups[index], present[index].mode & 0o777);
    }
    try {
      for (let index = 0; index < targets.length; index++) {
        const source = index ? `${generated}.pub` : generated;
        if (present[index]) io.renameSync(source, targets[index]);
        else io.linkSync(source, targets[index]);
        installed.push(index);
        if (!present[index]) io.unlinkSync(source);
      }
    } catch {
      let restored = true;
      for (const index of installed.reverse()) {
        try {
          if (present[index]) io.renameSync(backups[index], targets[index]);
          else io.unlinkSync(targets[index]);
        } catch { restored = false; }
      }
      preserveRecovery = !restored;
      throw fail(restored ? 'Key installation failed; the original SSH key pair was restored' : 'Key installation failed and automatic restoration was incomplete; original keys remain in the recovery directory', 500, { restored, ...(restored ? {} : { recoveryDirectory: staging }) });
    }
    return { publicKey, keyPath: targets[0] };
  } finally {
    if (!preserveRecovery) {
      // This is an exclusively created private staging directory under .ssh.
      if (path.dirname(staging) === sshDirectory && path.basename(staging).startsWith('.panel-key-')) {
        try { io.rmSync(staging, { recursive: true, force: true }); } catch {}
      }
    }
  }
}

module.exports = { generateKeyPair };
