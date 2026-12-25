-- What actually arrived in the bank, entered by the admin when approving a
-- transfer (compared with payments.amount, the euro amount that was due).
alter table payments add column received numeric(10, 2);
