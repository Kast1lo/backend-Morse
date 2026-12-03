import type { PublicProfile } from '../../users/interfaces/user.interface';

export type MaterialKindName = 'FILE' | 'LINK';
export type MaterialStatusName = 'UPLOADING' | 'PROCESSING' | 'READY';
export type PreviewSize = 'thumb' | 'large';

/** A material as the API shows it. */
export interface MaterialView {
  id: string;
  conversationId: string;
  kind: MaterialKindName;
  status: MaterialStatusName;
  createdAt: Date;
  author: PublicProfile;
  /** Files only. */
  file: {
    name: string;
    size: number;
    isImage: boolean;
    width: number | null;
    height: number | null;
    /** Download URL (always as an attachment). */
    url: string;
  } | null;
  /** Links only. */
  link: {
    url: string;
    title: string | null;
    description: string | null;
    siteName: string | null;
  } | null;
  /** WebP previews made by the server: images, and pictures of link pages. */
  preview: Record<PreviewSize, string> | null;
  /** Whether the viewer may delete it: its author, or in a room the owner and admins. */
  canDelete: boolean;
}

export interface StorageQuotaView {
  used: number;
  limit: number;
  plan: 'free' | 'pro';
}

/** A material the viewer uploaded, in any conversation (to free space, even after leaving a room). */
export interface OwnMaterialView {
  id: string;
  conversationId: string;
  kind: MaterialKindName;
  status: MaterialStatusName;
  createdAt: Date;
  name: string;
  size: number;
}

/** What a page tells about itself (Open Graph, title), before cleaning. */
export interface PageMeta {
  title: string | null;
  description: string | null;
  siteName: string | null;
  /** Absolute http(s) URL, or null. */
  image: string | null;
}

export interface FetchedResource {
  /** Where the content finally came from, after redirects. */
  url: string;
  contentType: string;
  body: Buffer;
}

export interface ImagePreviews {
  thumb: Buffer;
  large: Buffer;
  width: number;
  height: number;
}

/** Background jobs of the materials queue. */
export type MaterialJob =
  | { name: 'process-file'; data: { id: string } }
  | { name: 'fetch-link'; data: { id: string } }
  | { name: 'delete-objects'; data: { ids: string[] } }
  | { name: 'expire-uploads'; data: Record<string, never> };

/** What the viewer is in a conversation: rooms let the owner and admins moderate the library. */
export interface MaterialAccess {
  kind: 'DIRECT' | 'ROOM';
  role: 'OWNER' | 'ADMIN' | 'MEMBER';
}
