function parsePorcelain(raw) {
  const output = String(raw || '');
  if (!output) return [];
  const invalid = () => { throw new Error('Invalid Git status output'); };
  if (!output.endsWith('\0')) invalid();
  const records = output.split('\0');
  const files = [];
  for (let index = 0; index < records.length - 1; index++) {
    const record = records[index];
    const code = record.slice(0, 2);
    if (record.length < 4 || record[2] !== ' ' || !/^[ MADRCU?!T]{2}$/.test(code)) invalid();
    // Porcelain v1 -z emits the destination first, then the original name in
    // a separate NUL record for renames/copies. Neither name is C-quoted.
    if (/[RC]/.test(code)) {
      index++;
      if (index >= records.length - 1 || !records[index]) invalid();
    }
    files.push({ status: code.trim(), file: record.slice(3) });
  }
  return files;
}

function literalFileArgs(command, file) {
  // '--' ends options but still permits Git pathspec magic and wildcard matches.
  return ['--literal-pathspecs', command, '--', file];
}

module.exports = { parsePorcelain, literalFileArgs };
