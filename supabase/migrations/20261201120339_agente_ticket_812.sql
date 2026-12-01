-- Cambios de estructura aplicados por el Agente IA (ticket #812, neura-erp-distribuidorajm). Ya están en la base.

-- Cabecera del recibo de pago a proveedor
create table if not exists distribuidorajmerp.pagos_proveedores (id uuid primary key default gen_random_uuid(), empresa_id uuid not null, proveedor_id uuid not null, numero_recibo text not null, fecha date not null, medio_pago text not null, monto numeric not null check (monto > 0), observacion text, comprobante_path text, comprobante_mime text, estado text not null default 'activo', created_by uuid, usuario_nombre text, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
grant TRIGGER, REFERENCES, TRUNCATE, DELETE, UPDATE, SELECT, INSERT on "distribuidorajmerp".pagos_proveedores to anon;
grant INSERT, SELECT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER on "distribuidorajmerp".pagos_proveedores to authenticated;
grant TRIGGER, REFERENCES, TRUNCATE, DELETE, UPDATE, SELECT, INSERT on "distribuidorajmerp".pagos_proveedores to service_role;
alter table "distribuidorajmerp".pagos_proveedores enable row level security;
create policy pagos_proveedores_delete_1 on "distribuidorajmerp".pagos_proveedores for delete to public using (distribuidorajmerp.puede_acceder_empresa(empresa_id));
create policy pagos_proveedores_insert_2 on "distribuidorajmerp".pagos_proveedores for insert to public with check (distribuidorajmerp.puede_acceder_empresa(empresa_id));
create policy pagos_proveedores_select_3 on "distribuidorajmerp".pagos_proveedores for select to public using (distribuidorajmerp.puede_acceder_empresa(empresa_id));
create policy pagos_proveedores_update_4 on "distribuidorajmerp".pagos_proveedores for update to public using (distribuidorajmerp.puede_acceder_empresa(empresa_id)) with check (distribuidorajmerp.puede_acceder_empresa(empresa_id));

-- Facturas (compras) que cancela cada recibo, total o parcialmente
create table if not exists distribuidorajmerp.pagos_proveedores_detalle (id uuid primary key default gen_random_uuid(), empresa_id uuid not null, pago_id uuid not null references distribuidorajmerp.pagos_proveedores(id), compra_id uuid not null, monto numeric not null check (monto > 0), created_at timestamptz not null default now(), updated_at timestamptz not null default now(), activo boolean not null default true);
grant TRIGGER, REFERENCES, TRUNCATE, DELETE, UPDATE, SELECT, INSERT on "distribuidorajmerp".pagos_proveedores_detalle to anon;
grant INSERT, SELECT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER on "distribuidorajmerp".pagos_proveedores_detalle to authenticated;
grant TRIGGER, REFERENCES, TRUNCATE, DELETE, UPDATE, SELECT, INSERT on "distribuidorajmerp".pagos_proveedores_detalle to service_role;
alter table "distribuidorajmerp".pagos_proveedores_detalle enable row level security;
create policy pagos_proveedores_detalle_delete_1 on "distribuidorajmerp".pagos_proveedores_detalle for delete to public using (distribuidorajmerp.puede_acceder_empresa(empresa_id));
create policy pagos_proveedores_detalle_insert_2 on "distribuidorajmerp".pagos_proveedores_detalle for insert to public with check (distribuidorajmerp.puede_acceder_empresa(empresa_id));
create policy pagos_proveedores_detalle_select_3 on "distribuidorajmerp".pagos_proveedores_detalle for select to public using (distribuidorajmerp.puede_acceder_empresa(empresa_id));
create policy pagos_proveedores_detalle_update_4 on "distribuidorajmerp".pagos_proveedores_detalle for update to public using (distribuidorajmerp.puede_acceder_empresa(empresa_id)) with check (distribuidorajmerp.puede_acceder_empresa(empresa_id));
