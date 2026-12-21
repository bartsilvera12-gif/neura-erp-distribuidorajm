-- Cambios de estructura aplicados por el Agente IA (ticket #1218, neura-erp-distribuidorajm). Ya están en la base.

-- Registrar notas de crédito recibidas de proveedores
create table if not exists distribuidorajmerp.notas_credito_proveedor (id uuid primary key default gen_random_uuid(), empresa_id uuid not null, proveedor_id uuid not null, compra_id uuid, numero_nota text not null, fecha date not null, motivo text not null, monto numeric not null check (monto > 0), saldo_anterior numeric, saldo_posterior numeric, observacion text, comprobante_path text, comprobante_mime text, estado text not null default 'activo', created_by uuid, usuario_nombre text, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
grant INSERT, SELECT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER on "distribuidorajmerp".notas_credito_proveedor to anon;
grant INSERT, SELECT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER on "distribuidorajmerp".notas_credito_proveedor to authenticated;
grant INSERT, SELECT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER on "distribuidorajmerp".notas_credito_proveedor to service_role;
alter table "distribuidorajmerp".notas_credito_proveedor enable row level security;
create policy notas_credito_proveedor_delete_1 on "distribuidorajmerp".notas_credito_proveedor for delete to public using (distribuidorajmerp.puede_acceder_empresa(empresa_id));
create policy notas_credito_proveedor_insert_2 on "distribuidorajmerp".notas_credito_proveedor for insert to public with check (distribuidorajmerp.puede_acceder_empresa(empresa_id));
create policy notas_credito_proveedor_select_3 on "distribuidorajmerp".notas_credito_proveedor for select to public using (distribuidorajmerp.puede_acceder_empresa(empresa_id));
create policy notas_credito_proveedor_update_4 on "distribuidorajmerp".notas_credito_proveedor for update to public using (distribuidorajmerp.puede_acceder_empresa(empresa_id)) with check (distribuidorajmerp.puede_acceder_empresa(empresa_id));

-- Qué factura descuenta cada nota de crédito y con qué saldo antes/después
create table if not exists distribuidorajmerp.notas_credito_proveedor_aplicaciones (id uuid primary key default gen_random_uuid(), empresa_id uuid not null, nota_id uuid not null references distribuidorajmerp.notas_credito_proveedor(id), compra_id uuid not null, monto numeric not null check (monto > 0), saldo_anterior numeric, saldo_posterior numeric, created_at timestamptz not null default now(), updated_at timestamptz not null default now(), activo boolean not null default true);
grant INSERT, SELECT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER on "distribuidorajmerp".notas_credito_proveedor_aplicaciones to anon;
grant INSERT, SELECT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER on "distribuidorajmerp".notas_credito_proveedor_aplicaciones to authenticated;
grant INSERT, SELECT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER on "distribuidorajmerp".notas_credito_proveedor_aplicaciones to service_role;
alter table "distribuidorajmerp".notas_credito_proveedor_aplicaciones enable row level security;
create policy notas_credito_proveedor_aplicaciones_delete_1 on "distribuidorajmerp".notas_credito_proveedor_aplicaciones for delete to public using (distribuidorajmerp.puede_acceder_empresa(empresa_id));
create policy notas_credito_proveedor_aplicaciones_insert_2 on "distribuidorajmerp".notas_credito_proveedor_aplicaciones for insert to public with check (distribuidorajmerp.puede_acceder_empresa(empresa_id));
create policy notas_credito_proveedor_aplicaciones_select_3 on "distribuidorajmerp".notas_credito_proveedor_aplicaciones for select to public using (distribuidorajmerp.puede_acceder_empresa(empresa_id));
create policy notas_credito_proveedor_aplicaciones_update_4 on "distribuidorajmerp".notas_credito_proveedor_aplicaciones for update to public using (distribuidorajmerp.puede_acceder_empresa(empresa_id)) with check (distribuidorajmerp.puede_acceder_empresa(empresa_id));

-- Evitar registrar dos veces la misma nota de crédito
create unique index if not exists notas_credito_proveedor_uq_numero on distribuidorajmerp.notas_credito_proveedor (empresa_id, proveedor_id, lower(numero_nota)) where estado = 'activo';
