---
layout: post
title: "Gateway Design"
date: 2026-12-10
categories: ["engineering", "architecture"]
---
This is a tech log for the @SILCAI gateway update.


This log will cover three sections:

1. The previous server gateway & the collapse log
2. New architecture
3. The gateway deploy process

# SECTION I


## What the September 13 outage logs show


On September 13, 2026, the authentication service recorded **3,778 failures across 4,265 login attempts (88.6%)**. The 09:21 and 09:22 minute buckets accounted for 1,271 of those failures. In the same window, Docker recorded a health-check failure classified as `healthcheck_missing_curl`. The application log shows a separate chat-service shutdown and startup sequence around 09:53:40.


```text
timestamp                       service       level  category
2026-09-13 09:21:00.356         auth_service  error  other
2026-09-13 09:21:01.105         auth_service  error  other
2026-09-13T09:21:25.003+08:00  dockerd       info   healthcheck_missing_curl
2026-09-13 09:53:39.987         chat_service  info   other
2026-09-13 09:53:40.580         chat_service  info   other
```


Selected rows from the sanitized application and Docker exports, with caller locations omitted. Application timestamps have no timezone marker. The timeline assumes they use the same UTC+08:00 offset as the Docker export. The chat lifecycle interpretation comes from matching the recorded caller locations to a historical source snapshot.


The clearest user-facing symptom was the spike in failed logins. The health-check classification points to a probe that could not run, and the later chat lifecycle events are consistent with a restart. The incident’s root cause remains undetermined. The gateway design below shows how a downstream failure could affect more requests, including through synchronous discovery lookups and a fresh gRPC connection on every forwarded request.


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


Diagram: legacy gateway request flow. The rendered diagram is an inline SVG in the original post file; its mermaid source is in the code block above.


## This gateway has 4 daunting problems

1. Super_daddy etcd :(

Every HTTP request in this gateway syncs against etcd —


Stability risk: at high QPS, etcd eats the full read pressure — uh — it really shouldn't.


As a result, the moment the network jitters, responses slow down, or etcd crashes, the entire gateway is instantly paralyzed.

1. one-night love 4 rpc

This server dials a gRPC conn — and then just throws it away!!!


Like the first problem — the TCP 3-way handshake and the HTTP/2 handshake on every request totally waste hardware resources!


The short-lived conn leaves countless (4 real countless, to me) TIME_WAIT states, exhausting local ports; that might be the main reason 4 THROTTLE %.

1. only_u~~~~

Actually, if u delve into the architecture of this server, u can see several IPs in the pool — however, both IP 2 & 3 are just for showcase — yup, for showcase. Which means after the torture from etcd & RPC, all the traffic ends up going to one destination. For example, once etcd marks a server disabled, the load balancer drops this Mr. Disabled server straight into the Super Mario game.

1. Timeout Control and Request Lifecycle

This one is not that serious, but still — for RPC there are two stages: building the conn + the RPC. The previous archi starts the countdown only once the conn is built up — it's kind of dangerous cuz of accumulation — uhh, it doesn't mean OOM is inevitable — but it is a real risk, so it can be avoided.


# **SECTION II**


Now we have some brilliant, tremendous, outstanding architecture!


```mermaid
flowchart TB
    subgraph NEW["New · b41b020"]
      direction TB
      CF["P/config/config.go"]
      NM["G/main.go"]
      NC["G/internal/handler/chat_conversations.go"]
      NH["G/internal/handler/handler.go"]
      ND["G/internal/handler/forward_discovery.go"]
      SM["G/internal/servicemanager/manager.go"]
      RM["P/servicediscovery/route_manager.go"]
      SN["P/servicediscovery/snapshot.go<br/>RouteManager snapshot methods"]
      LB["G/internal/loadbalancer/loadbalancer.go"]
      GC["G/internal/grpcclient/manager.go"]
      NE[("etcd")]
      NB["Business gRPC services"]

      CF -.->|"ServiceDiscoveryConfig: refresh, staleness window, shadow sampling"| SM
      NM -.->|"NewRouteManager → handler.Init: pass same instance"| NH
      NH -.->|"Init → NewServiceManager: start run"| SM
      SM -.->|"run → ReadSnapshot / WaitForSnapshotChange"| SN
      SM -.->|"seedRoutes → PutRouteBatch"| SN
      SN -.->|"transactional read, same revision, Watch from next revision, batch backfill"| NE
      SM -.->|"snapshot publish callback retainSnapshotChannels"| ND
      ND -.->|"RetainTargets: retire removed addresses after borrowed refs release"| GC

      NC -->|"sendConversationMessage → record started → handleRequest(c, started)"| NH
      NH -->|"normal mode: Lookup(routeKey)"| SM
      SM -->|"return same-version route + instance snapshot"| NH
      NH -->|"gatewayAddresses: normalize + dedupe"| ND
      ND -->|"return candidate addresses to handler"| NH
      NH -->|"Select(serviceName, addresses)"| LB
      LB -->|"round-robin per service, return one address"| NH
      NH -->|"GetClient(ctx, address): borrow shared connection within request budget"| GC
      GC -->|"return channel + release"| NH
      NH -->|"conn.Invoke: one business RPC"| NB
      NB -->|"return result, handler replies HTTP + releases borrow"| NH
      NH -->|"shadow mode only: GetRoute / GetServiceAddresses, still first address"| RM
      RM -->|"direct in-request query"| NE
      NH -.->|"shadow sampling: compareDiscovery, compare selection only"| ND
      ND -.->|"Lookup: read snapshot for comparison, no more RPC"| SM
    end
```


There are three things about the new archi I want to highlight as the innovations:

1. Decoupling from etcd

In the previous design, the entire system depended heavily on etcd.


To fix that, I came up with this: with ServiceManager and Snapshot, the request chain no longer visits etcd every time — it checks the local snapshot first. So how does etcd stay in the loop? It updates through lookups too — Watch and ReadSnapshot are the two pieces that pull updates from etcd.


Why did I call this decoupling? Because etcd acts as the control plane, and now it is isolated from the data plane. So etcd won't collapse easily, and even if it fails, users won't feel it.

1. I/O killer

The old one kind of just scales I/O, hh, maybe it can scale an I/O LLM.


😊 🤝


For HTTP/2 — via GC (grpcclient.manager) — this architecture pools RPCs: NH looks up GetClient(ctx, address), and RPCs are no longer closed, they're released. As a result, this design keeps TIME_WAIT and the TCP 3-way handshake under control, at an acceptable level.

1. Load balancer

Like the problem above — the previous server locked onto one address, which overloaded it.


So, yup — load balancer: one straightforward path. One more thing: add a request time budget, starting at NC and counting through NH — GC sends the request within the deadline.
