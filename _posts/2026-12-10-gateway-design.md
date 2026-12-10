---
layout: post
title: "Gateway Design"
date: 2026-12-10
categories: [engineering, architecture]
---

This is a tech log for @SILCAI gateway update.
This log will cover three sections:
1. The previous server gateway & the collapse log
2. New architecture
3. The gateway deploy process


SECTION I:

```mermaid
flowchart TB
  subgraph OLD["Legacy · 71a55af"]
    direction TB
    OM["G/main.go"]
    OA["P/servicediscovery/route_manager.go<br/>Startup-side RouteManager"]
    OC["G/internal/handler/chat_conversations.go"]
    OH["G/internal/handler/handler.go"]
    OR["P/servicediscovery/route_manager.go<br/>Forwarding-side RouteManager"]
    OE[("etcd")]
    OB["Business gRPC services"]

    OM -.->|"initServiceDiscovery → NewRouteManager / LoadRoutes / WatchRoutes"| OA
    OA -.->|"Write config routes; watch change logs; no snapshots for requests"| OE
    OC -->|"sendConversationMessage → Rewrite internal routes → handleRequest(c)"| OH
    OH -->|"GetRoute(routeKey) → GetServiceAddresses(serviceName)"| OR
    OR -->|"Every successful dynamic forward reads twice, synchronously"| OE
    OR -->|"Return route and addresses; handler takes addresses[0]"| OH
    OH -->|"grpc.Dial → WithTimeout → conn.Invoke"| OB
    OB -->|"After return, conn.Close; handler writes HTTP response"| OH
  end
```

This gateway has 4 daunting problems

1. Super_daddy etcd :(
Every HTTP request in this gateway syncs against etcd —
stability risk: at high QPS, etcd eats the full read pressure — uh — it really shouldn't.
As a result, the moment the network jitters, responses slow down, or etcd crashes, the entire gateway is instantly paralyzed.

2. one-night love 4 rpc
This server dials a gRPC conn — however, it is disposable!!!
Like the 1st problem — the TCP 3-way handshake and the HTTP/2 handshake on every request are totally wasting hardware resources!
The short-lived conn leaves countless (4 real countless, to me) TIME_WAIT states, exhausting local ports; that might be the major reason 4 THROTTLE %.

3. only_u~~~~
Actually, if u delve into the architecture of this server, u can see several IPs in the pool — however, both IP 2 & 3 are just for showcase — yup, for showcase. Which means after the torture from etcd & RPC, all the traffic passed through ends up going to one destination. For example, once the etcd design has marked a server disabled, the load balancer drops this Mr. Disabled server straight into the Super Mario game.

4. Timeout Control and Request Lifecycle
This one is not that serious, but still — for RPC there are two stages: building the conn + the RPC. The previous archi starts the countdown only once the conn is built up — it's kind of dangerous cuz of accumulation — uhh, it does not mean inevitable OOM — but it is risky to have one, so it can be avoided.


Every HTTP request hits etcd (two behaviors: etcd route & etcd address) —
