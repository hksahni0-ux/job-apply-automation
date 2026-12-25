-- Plans are priced in US dollars but paid by euro bank transfer: keep both the
-- plan price and the euro amount asked for (amount/currency) on each payment.
alter table payments
    add column price          numeric(10, 2),
    add column price_currency text;
