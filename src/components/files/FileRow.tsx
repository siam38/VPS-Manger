import React from 'react';
import { Folder as FolderIcon, MoreHorizontal } from 'lucide-react';
import { formatBytes, formatDate } from '../../lib/utils';
import { fileIcon, typeLabel } from '../../lib/fileIcons';

export interface FileItem {
  name: string;
  path: string;
  isDirectory: boolean;
  size: number;
  modified: string;
  permissions: string;
}

interface RowProps {
  item: FileItem;
  selected: boolean;
  cut: boolean;
  view: 'list' | 'grid';
  onOpen: (item: FileItem) => void;
  onToggle: (item: FileItem, event: React.MouseEvent | React.ChangeEvent) => void;
  onMenu: (item: FileItem, x: number, y: number) => void;
}

export const FileRow = React.memo(function FileRow({
  item, selected, cut, view, onOpen, onToggle, onMenu,
}: RowProps) {
  const { Icon, color } = fileIcon(item.name, item.isDirectory);
  const openMenu = (event: React.MouseEvent<HTMLButtonElement | HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const bounds = event.currentTarget.getBoundingClientRect();
    onMenu(item, event.clientX || bounds.left, event.clientY || bounds.bottom);
  };
  const selection = (
    <label className="w-8 h-10 flex items-center justify-center cursor-pointer shrink-0" title={`Select ${item.name}`}>
      <input type="checkbox" checked={selected} aria-label={`Select ${item.name}`}
        onClick={event => event.stopPropagation()} onChange={event => onToggle(item, event)}
        className="w-4 h-4 accent-accent cursor-pointer" />
    </label>
  );
  const actions = (
    <button type="button" onClick={openMenu} aria-label={`Actions for ${item.name}`}
      aria-haspopup="menu" className="w-8 h-10 flex items-center justify-center rounded-control text-muted hover:text-ink hover:bg-raised transition-colors">
      <MoreHorizontal className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
    </button>
  );

  if (view === 'grid') return (
    <div onContextMenu={openMenu}
      className={`relative rounded-card border p-3 transition-colors ${selected ? 'border-accent/40 bg-accent/5' : 'border-line bg-surface hover:bg-raised'} ${cut ? 'opacity-50' : ''}`}>
      <div className="flex items-center justify-between -mx-1 -mt-2 mb-2">{selection}{actions}</div>
      <button type="button" onClick={() => onOpen(item)} title={item.name}
        aria-label={`Open ${item.isDirectory ? 'folder' : 'file'} ${item.name}`}
        className="w-full flex flex-col items-start gap-3 text-left rounded-control">
        <Icon className={`w-4 h-4 ${color}`} strokeWidth={1.5} aria-hidden="true" />
        <span className="text-meta text-ink w-full truncate">{item.name}</span>
        <span className="text-label text-muted font-mono tabular">{item.isDirectory ? 'Folder' : formatBytes(item.size)}</span>
      </button>
    </div>
  );

  return (
    <div role="row" aria-selected={selected} onContextMenu={openMenu}
      className={`group relative grid items-center gap-3 px-3 sm:px-4 min-h-12 sm:min-h-10 transition-colors
        grid-cols-[32px_minmax(0,1fr)_32px] sm:grid-cols-[32px_minmax(0,1fr)_80px_32px]
        lg:grid-cols-[32px_minmax(0,1fr)_80px_112px_32px] xl:grid-cols-[32px_minmax(0,1fr)_56px_80px_112px_32px]
        ${selected ? 'bg-accent/[0.08]' : 'hover:bg-raised/60'} ${cut ? 'opacity-50' : ''}`}>
      {selected && <span className="absolute left-0 inset-y-0 w-0.5 bg-accent" aria-hidden="true" />}
      <div role="cell">{selection}</div>
      <div role="cell" className="min-w-0">
        <button type="button" onClick={() => onOpen(item)}
          aria-label={`Open ${item.isDirectory ? 'folder' : 'file'} ${item.name}`}
          className="flex items-center gap-2 text-left w-full min-w-0 min-h-10 rounded-control">
          <Icon className={`w-4 h-4 shrink-0 ${color}`} strokeWidth={1.5} aria-hidden="true" />
          <span className="min-w-0 flex-1">
            <span className="block text-body text-ink truncate">{item.name}</span>
            <span className="sm:hidden block text-label text-muted font-mono tabular truncate">
              {item.isDirectory ? 'Folder' : formatBytes(item.size)} · {formatDate(item.modified)}
            </span>
          </span>
        </button>
      </div>
      <span role="cell" className="text-label text-muted font-mono text-right hidden xl:block truncate">{typeLabel(item.name, item.isDirectory)}</span>
      <span role="cell" className="text-meta text-muted font-mono tabular text-right hidden sm:block">{item.isDirectory ? '—' : formatBytes(item.size)}</span>
      <span role="cell" className="text-meta text-muted font-mono tabular text-right hidden lg:block">{formatDate(item.modified)}</span>
      <div role="cell">{actions}</div>
    </div>
  );
});

export function EmptyState({ searching, onNewFile, onNewFolder, onUpload }: {
  searching: boolean; onNewFile: () => void; onNewFolder: () => void; onUpload: () => void;
}) {
  return (
    <div className="empty h-full justify-center">
      <FolderIcon className="w-4 h-4 text-muted mb-3" strokeWidth={1.5} aria-hidden="true" />
      <p className="empty-title">{searching ? 'No matching files' : 'This folder is empty'}</p>
      <p className="empty-sub">{searching ? 'Try another name or clear the filter' : 'Create a file or folder, or upload from your device'}</p>
      {!searching && <div className="flex flex-wrap items-center justify-center gap-2 mt-4">
        <button className="btn btn-primary" onClick={onNewFile}>New file</button>
        <button className="btn btn-quiet" onClick={onNewFolder}>New folder</button>
        <button className="btn btn-quiet" onClick={onUpload}>Upload</button>
      </div>}
    </div>
  );
}
