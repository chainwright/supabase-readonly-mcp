-- For a throwaway project with pg_net enabled. Drops and recreates these tables.
drop view if exists customer_names, outbox;
drop table if exists orders, customers, salaries cascade;
drop function if exists wipe(), count_customers();

create table customers (id int primary key, name text, city text, password_hash text);
create table orders (id int primary key, customer_id int references customers, total numeric(10, 2));
create table salaries (person text, amount int);
insert into customers select g, 'Customer ' || g, (array['Cork', 'Dublin', 'Galway'])[1 + g % 3], 'hash' || g from generate_series(1, 300) g;
insert into orders select g, 1 + g % 300, g / 10.0 from generate_series(1, 5000) g;
insert into salaries values ('Ann', 90000);
alter table customers enable row level security;

create function wipe() returns int language sql security definer as 'delete from orders returning id';
create function count_customers() returns bigint language plpgsql as 'begin return (select count(*) from public.customers); end';
create view outbox as select * from net._http_response;

do $$ begin
  if not exists (select from pg_roles where rolname = 'agent_reader') then
    create role agent_reader login password 'change-me';
  end if;
end $$;
grant usage on schema public to agent_reader;
grant select on orders, outbox to agent_reader;
grant select (id, name, city) on customers to agent_reader;
