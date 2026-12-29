-- Emplacements archivés de l'inventaire (Contrôle > Stock > Inventaire) : masqués de la liste à compter,
-- pour tous les administrateurs et d'un inventaire à l'autre, jusqu'à désarchivage.
create table if not exists public.inventaire_emplacements_archives (
  cle         text primary key, -- emplacement normalisé (majuscules, sans espaces)
  nom         text not null,
  archive_par text,
  archive_at  timestamptz not null default now()
);
alter table public.inventaire_emplacements_archives enable row level security;
grant select, insert, update, delete on public.inventaire_emplacements_archives to authenticated;
drop policy if exists "inventaire_emplacements_archives_admin" on public.inventaire_emplacements_archives;
create policy "inventaire_emplacements_archives_admin" on public.inventaire_emplacements_archives for all using (public.current_user_role() = 'admin') with check (public.current_user_role() = 'admin');
