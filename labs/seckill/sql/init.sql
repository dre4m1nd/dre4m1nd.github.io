-- seckill-lab 初始化脚本
-- docker exec -i mysql-lab mysql -uroot < sql/init.sql

create database if not exists seckill;
use seckill;

drop table if exists stock;
create table stock (
    id      int primary key,
    qty     int not null,
    version int not null default 0
) engine = innodb;

insert into stock (id, qty, version) values (1, 100, 0);

-- 订单表：uid 做主键，天然挡住 MQ 重复投递
drop table if exists orders;
create table orders (
    uid        varchar(64) primary key,
    item_id    int         not null default 1,
    qty        int         not null default 1,
    created_at timestamp   not null default current_timestamp
) engine = innodb;

-- 如果要做「每人限 N 件」的库端兜底，用这个唯一索引配合累加
-- （Redis 侧已经限购，这里是最终一致性检查）
drop table if exists order_items;
create table order_items (
    uid     varchar(64) not null,
    item_id int         not null,
    qty     int         not null,
    primary key (uid, item_id)
) engine = innodb;
