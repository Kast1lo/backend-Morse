export type Op =
  { at: number; insert: string } | { at: number; delete: number };

export type ApplyResult =
  | { ok: true; text: string }
  | {
      ok: false;
      reason:
        'out_of_range' | 'splits_character' | 'too_long' | 'forbidden_text';
    };
