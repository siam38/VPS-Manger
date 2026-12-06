function createSyncEngine({ runGit, restartApp = () => {}, report = () => {}, log = () => {} }) {
  const fail = (repo, message) => {
    report(repo, { state: 'error', lastError: message, updatedAt: Date.now() });
    log(`[${repo}] ${message}`);
    return false;
  };
  const success = repo => {
    report(repo, { state: 'idle', lastError: null, updatedAt: Date.now() });
    return true;
  };
  function status(repo) {
    const result = runGit(repo, ['status', '--porcelain']);
    if (!result.ok) { fail(repo, 'Unable to read repository status'); return null; }
    if (result.output.split('\n').some(line => /^(?:DD|AU|UD|UA|DU|AA|UU) /.test(line))) {
      fail(repo, 'Unresolved conflicts require manual resolution; auto-sync is paused');
      return null;
    }
    return result.output;
  }
  function branch(repo) {
    const result = runGit(repo, ['branch', '--show-current']);
    if (!result.ok || !result.output || result.output.startsWith('-')) {
      fail(repo, 'A checked-out branch is required for auto-sync');
      return null;
    }
    return result.output.trim();
  }
  function autoPull(repo, config) {
    if (!config.autoPull) return true;
    const changes = status(repo);
    if (changes === null) return false;
    // Let the commit pass preserve local edits before attempting integration.
    if (changes) return true;
    const name = branch(repo);
    if (!name) return false;
    if (!runGit(repo, ['fetch', 'origin']).ok) return fail(repo, 'Fetch failed; check remote access');
    const behind = runGit(repo, ['rev-list', '--count', `HEAD..origin/${name}`]);
    if (!behind.ok) return fail(repo, 'Unable to compare the local and remote branch');
    if (Number(behind.output) === 0) return true;
    const result = runGit(repo, ['pull', '--ff-only', '--no-edit', 'origin', name]);
    if (!result.ok) return fail(repo, 'Pull requires manual reconciliation; local commits and remote history were preserved');
    if (config.pm2App) {
      try { restartApp(config.pm2App); }
      catch { return fail(repo, 'Repository updated, but the linked app could not restart'); }
    }
    return success(repo);
  }
  function autoCommitAndPush(repo, config) {
    const changes = status(repo);
    if (changes === null) return false;
    if (changes) {
      if (!runGit(repo, ['add', '-A']).ok) return fail(repo, 'Unable to stage local changes');
      const staged = runGit(repo, ['diff', '--cached', '--name-only']);
      if (!staged.ok) return fail(repo, 'Unable to inspect staged changes');
      if (staged.output) {
        const timestamp = new Date().toISOString().replace('T', ' ').replace(/\..+/, '');
        const message = String(config.commitMessage || 'auto-sync: {timestamp}').replace('{timestamp}', timestamp);
        if (!runGit(repo, ['commit', '-m', message]).ok) return fail(repo, 'Commit failed; local changes were retained');
      }
    }
    if (!config.autoPush) return success(repo);
    const name = branch(repo);
    if (!name) return false;
    // Retry pending commits even when there are no new working-tree changes.
    if (runGit(repo, ['push', 'origin', name]).ok) return success(repo);
    if (config.autoResolveConflicts) {
      const pulled = runGit(repo, ['pull', '--ff-only', '--no-edit', 'origin', name]);
      if (!pulled.ok) return fail(repo, 'Push rejected; reconcile the branches manually. Local commits and remote history were preserved');
      if (runGit(repo, ['push', 'origin', name]).ok) return success(repo);
    }
    return fail(repo, 'Push failed; local commits were retained for retry');
  }
  function syncRepo(repo, config) {
    if (!config.enabled) return true;
    if (!autoPull(repo, config)) return false;
    return autoCommitAndPush(repo, config);
  }
  return { autoPull, autoCommitAndPush, syncRepo };
}

module.exports = { createSyncEngine };
