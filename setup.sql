-- Run as postgres, in the SQL editor. Change the password, the tables and the columns.
create role agent_reader login password 'change-me';
grant usage on schema public to agent_reader;

-- A whole table.
grant select on orders to agent_reader;

-- Only some columns of a table.
grant select (id, name, city) on customers to agent_reader;

-- Tables with row-level security stay empty for the agent until a policy lets it read.
create policy "agent_reader can read customers" on customers
  for select to agent_reader using (true);
