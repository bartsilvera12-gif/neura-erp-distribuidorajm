-- Cambios de estructura aplicados por el Agente IA (ticket #1359, neura-erp-distribuidorajm). Ya están en la base.

-- Guardar titular, fecha de recepción, tipo (al día/diferido) y estado (recibido/cobrado) de los cheques cobrados
alter table distribuidorajmerp.caja_movimientos add column if not exists cheque_titular text, add column if not exists cheque_fecha_recepcion date, add column if not exists cheque_tipo text, add column if not exists cheque_estado text;
