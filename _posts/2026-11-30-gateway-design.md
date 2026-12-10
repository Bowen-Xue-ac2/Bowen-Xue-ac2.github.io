---
layout: post
title: "Gateway Design"
date: 2026-11-30
categories: [engineering, architecture]
---

This is a tech log for @SILCAI gateway update.
This log will cover three sections:
1. The previous server gateway & the collapse log
2. New architecture
3. The gatte way deploy process


SECTION I:

flowchart TB
  subgraph OLD["旧版 · 71a55af"]
    direction TB
    OM["G/main.go"]
    OA["P/servicediscovery/route_manager.go<br/>启动侧 RouteManager"]
    OC["G/internal/handler/chat_conversations.go"]
    OH["G/internal/handler/handler.go"]
    OR["P/servicediscovery/route_manager.go<br/>转发侧 RouteManager"]
    OE[("etcd")]
    OB["业务 gRPC 服务"]

    OM -.->|"initServiceDiscovery → NewRouteManager / LoadRoutes / WatchRoutes"| OA
    OA -.->|"写入配置路由；监听变更日志，不给请求供快照"| OE
    OC -->|"sendConversationMessage → 改写内部路由 → handleRequest(c)"| OH
    OH -->|"GetRoute(routeKey) → GetServiceAddresses(serviceName)"| OR
    OR -->|"每次成功动态转发同步读取两次"| OE
    OR -->|"返回路由和地址；handler 取 addresses[0]"| OH
    OH -->|"grpc.Dial → WithTimeout → conn.Invoke"| OB
    OB -->|"返回后 conn.Close，handler 写 HTTP 响应"| OH
  end

  this gateway has 4 daunting problems

every http request point to the etcd (two behavior etcd route&etcd address)-
