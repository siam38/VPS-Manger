import React, { useEffect, useRef, useState } from 'react';
import { Download, FileArchive, FileText, Maximize2, Minus, Plus, RotateCw, X } from 'lucide-react';
import { fetchBlobUrl } from '../lib/api';
import { classifyFile, KIND_LABEL, type FileKind } from '../lib/fileTypes';
import { formatBytes } from '../lib/utils';
import { useWorkspaceDialog } from '../lib/workspaceDialog';

interface Props {
  path: string;
  name: string;
  size: number;
  onClose: () => void;
  onDownload: () => void;
}

const MAX_PREVIEW_BYTES = 32 * 1024 * 1024;

export default function FilePreview({ path, name, size, onClose, onDownload }: Props) {
  const kind: FileKind = classifyFile(name);
  const dialog = useWorkspaceDialog();
  const viewportRef = useRef<HTMLDivElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [imageSize, setImageSize] = useState({ width: 640, height: 480 });
  const [viewport, setViewport] = useState({ width: 640, height: 480 });
  const needsBlob = ['image', 'audio', 'video', 'pdf'].includes(kind);
  const tooLarge = size > MAX_PREVIEW_BYTES;

  useEffect(() => {
    setUrl(null);
    setError(null);
    setZoom(1);
    setRotation(0);
    setImageSize({ width: 640, height: 480 });
    if (!needsBlob || tooLarge) { setLoading(false); return; }
    const controller = new AbortController();
    let objectUrl: string | null = null;
    setLoading(true);
    fetchBlobUrl(path, { signal: controller.signal, maxBytes: MAX_PREVIEW_BYTES })
      .then(result => {
        if (controller.signal.aborted) { URL.revokeObjectURL(result.url); return; }
        objectUrl = result.url;
        setUrl(result.url);
      })
      .catch(error => {
        if (!controller.signal.aborted) setError(error.message || 'Could not load this file');
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [path, needsBlob, tooLarge, attempt]);

  useEffect(() => {
    const host = viewportRef.current;
    if (!host) return;
    const update = () => setViewport({ width: host.clientWidth, height: host.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  const rotated = rotation % 180 !== 0;
  const fit = Math.min(1,
    Math.max(1, viewport.width - 48) / (rotated ? imageSize.height : imageSize.width),
    Math.max(1, viewport.height - 48) / (rotated ? imageSize.width : imageSize.height),
  );
  const width = imageSize.width * fit * zoom;
  const height = imageSize.height * fit * zoom;
  const mediaError = () => setError('Your browser could not display this file. Download it to open in another application.');

  return (
    <div ref={dialog.ref} style={dialog.style} tabIndex={-1}
      className="fixed inset-0 z-[120] flex flex-col bg-canvas outline-none"
      role="dialog" aria-modal="true" aria-label={`Preview of ${name}`}
      onKeyDown={event => {
        if (event.key === 'Escape' && !event.defaultPrevented) { event.stopPropagation(); onClose(); }
      }}>
      <header className="flex items-center gap-2 px-3 sm:px-4 h-14 border-b border-line bg-surface shrink-0">
        <div className="min-w-0 flex-1">
          <p className="text-body font-medium text-ink truncate">{name}</p>
          <p className="text-label text-muted">{KIND_LABEL[kind]} · {formatBytes(size)}</p>
        </div>
        <button className="btn btn-quiet btn-sm" onClick={onDownload} aria-label={`Download ${name}`}>
          <Download className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
          <span className="hidden sm:inline">Download</span>
        </button>
        <button className="btn-icon" onClick={onClose} aria-label="Close preview">
          <X className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
        </button>
      </header>

      <div ref={viewportRef} className="flex-1 min-h-0 overflow-auto overscroll-contain">
        {loading ? (
          <div className="h-full flex items-center justify-center" role="status" aria-label="Loading preview">
            <div className="w-6 h-6 border-2 border-muted border-t-transparent rounded-full animate-spin" />
          </div>
        ) : error ? (
          <div className="empty h-full">
            <FileText className="w-4 h-4 text-muted mb-3" strokeWidth={1.5} aria-hidden="true" />
            <p className="empty-title">Preview unavailable</p>
            <p className="empty-sub">{error}</p>
            <div className="flex gap-2 mt-4">
              <button className="btn btn-quiet" onClick={() => setAttempt(value => value + 1)}>Retry</button>
              <button className="btn btn-primary" onClick={onDownload}>Download</button>
            </div>
          </div>
        ) : tooLarge || !needsBlob ? (
          <div className="empty h-full">
            {kind === 'archive'
              ? <FileArchive className="w-4 h-4 text-muted mb-3" strokeWidth={1.5} aria-hidden="true" />
              : <FileText className="w-4 h-4 text-muted mb-3" strokeWidth={1.5} aria-hidden="true" />}
            <p className="empty-title">{tooLarge ? 'This file is too large to preview' : 'Download to view this file'}</p>
            <p className="empty-sub">{tooLarge ? `Previews support files up to ${formatBytes(MAX_PREVIEW_BYTES)}` : `${KIND_LABEL[kind]} files open in their own application`}</p>
            <button className="btn btn-primary mt-4" onClick={onDownload}><Download className="w-4 h-4" strokeWidth={1.5} />Download {formatBytes(size)}</button>
          </div>
        ) : url && kind === 'image' ? (
          <div className="flex min-w-full min-h-full w-max p-6">
            <div className="relative shrink-0 m-auto" style={{ width: rotated ? height : width, height: rotated ? width : height }}>
              <img src={url} alt={name} draggable={false} onError={mediaError}
                onLoad={event => setImageSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
                className="absolute max-w-none select-none"
                style={{ width, height, left: '50%', top: '50%', transform: `translate(-50%, -50%) rotate(${rotation}deg)` }} />
            </div>
          </div>
        ) : url && kind === 'pdf' ? (
          <iframe src={url} title={name} className="w-full h-full min-h-64 border-0 bg-surface" onError={mediaError} />
        ) : url && kind === 'video' ? (
          <div className="flex items-center justify-center p-4 h-full">
            <video src={url} controls playsInline preload="metadata" onError={mediaError} aria-label={name} className="max-w-full max-h-full rounded-control" />
          </div>
        ) : url && kind === 'audio' ? (
          <div className="flex flex-col items-center justify-center gap-4 p-6 h-full">
            <p className="text-body text-ink break-all text-center">{name}</p>
            <audio src={url} controls preload="metadata" onError={mediaError} aria-label={name} className="w-full max-w-lg" />
          </div>
        ) : null}
      </div>

      {kind === 'image' && url && !error && (
        <div className="flex items-center justify-center gap-2 h-12 border-t border-line bg-surface shrink-0">
          <button className="btn-icon" disabled={zoom <= 0.25} onClick={() => setZoom(value => Math.max(0.25, value - 0.25))} aria-label="Zoom out"><Minus className="w-4 h-4" strokeWidth={1.5} /></button>
          <span className="text-meta font-mono text-muted tabular w-14 text-center">{Math.round(zoom * 100)}%</span>
          <button className="btn-icon" disabled={zoom >= 8} onClick={() => setZoom(value => Math.min(8, value + 0.25))} aria-label="Zoom in"><Plus className="w-4 h-4" strokeWidth={1.5} /></button>
          <button className="btn-icon" onClick={() => { setZoom(1); setRotation(0); }} aria-label="Fit image"><Maximize2 className="w-4 h-4" strokeWidth={1.5} /></button>
          <button className="btn-icon" onClick={() => setRotation(value => (value + 90) % 360)} aria-label="Rotate image"><RotateCw className="w-4 h-4" strokeWidth={1.5} /></button>
        </div>
      )}
    </div>
  );
}
