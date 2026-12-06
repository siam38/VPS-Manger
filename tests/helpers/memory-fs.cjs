function memoryFs(initial = {}) {
  const files = new Map(Object.entries(initial).map(([name, value]) => [name, String(value)]));
  const handles = new Map();
  let nextFd = 10;
  const missing = () => Object.assign(new Error('Missing fixture file'), { code: 'ENOENT' });
  const io = {
    files, handles,
    existsSync: filename => files.has(filename),
    readFileSync(filename) { if (!files.has(filename)) throw missing(); return files.get(filename); },
    writeFileSync(filename, value) { files.set(filename, String(value)); },
    renameSync(source, destination) { if (!files.has(source)) throw missing(); files.set(destination, files.get(source)); files.delete(source); },
    copyFileSync(source, destination) { if (!files.has(source)) throw missing(); files.set(destination, files.get(source)); },
    unlinkSync(filename) { if (!files.delete(filename)) throw missing(); },
    appendFileSync(filename, value) { files.set(filename, (files.get(filename) || '') + String(value)); },
    statSync(filename) { if (!files.has(filename)) throw missing(); return { size: Buffer.byteLength(files.get(filename)) }; },
    openSync(filename, mode) {
      if (mode === 'r' && !files.has(filename)) throw missing();
      if (!files.has(filename)) files.set(filename, '');
      const fd = nextFd++; handles.set(fd, filename); return fd;
    },
    closeSync(fd) { handles.delete(fd); },
    fstatSync(fd) { return io.statSync(handles.get(fd)); },
    readSync(fd, buffer, offset, length, position) {
      const source = Buffer.from(io.readFileSync(handles.get(fd)));
      return source.copy(buffer, offset, position, position + length);
    },
    promises: {
      async writeFile(filename, value) { io.writeFileSync(filename, value); },
      async rename(source, destination) { io.renameSync(source, destination); },
    },
  };
  return io;
}
module.exports = { memoryFs };
