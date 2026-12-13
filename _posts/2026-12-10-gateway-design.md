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

## I. The Previous Gateway

### What the September 13 outage logs show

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

### This gateway has 4 daunting problems

#### 1. Super_daddy etcd :(

Every HTTP request in this gateway syncs against etcd —

Stability risk: at high QPS, etcd eats the full read pressure — uh — it really shouldn't.

As a result, the moment the network jitters, responses slow down, or etcd crashes, the entire gateway is instantly paralyzed.

#### 2. one-night love 4 rpc

This server dials a gRPC conn — and then just throws it away!!!

Like the first problem — the TCP 3-way handshake and the HTTP/2 handshake on every request totally waste hardware resources!

The short-lived conn leaves countless (4 real countless, to me) TIME_WAIT states, exhausting local ports; that might be the main reason 4 THROTTLE %.

#### 3. only_u~~~~

Actually, if u delve into the architecture of this server, u can see several IPs in the pool — however, both IP 2 & 3 are just for showcase — yup, for showcase. Which means after the torture from etcd & RPC, all the traffic ends up going to one destination. For example, once etcd marks a server disabled, the load balancer drops this Mr. Disabled server straight into the Super Mario game.

#### 4. Timeout Control and Request Lifecycle

This one is not that serious, but still — for RPC there are two stages: building the conn + the RPC. The previous archi starts the countdown only once the conn is built up — it's kind of dangerous cuz of accumulation — uhh, it doesn't mean OOM is inevitable — but it is a real risk, so it can be avoided.

## II. New Architecture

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

### 1. Decoupling from etcd

In the previous design, the entire system depended heavily on etcd.

To fix that, I came up with this: with ServiceManager and Snapshot, the request chain no longer visits etcd every time — it checks the local snapshot first. So how does etcd stay in the loop? It updates through lookups too — Watch and ReadSnapshot are the two pieces that pull updates from etcd.

Why did I call this decoupling? Because etcd acts as the control plane, and now it is isolated from the data plane. So etcd won't collapse easily, and even if it fails, users won't feel it.

### 2. I/O killer

The old one kind of just scales I/O, hh, maybe it can scale an I/O LLM.

😊 🤝

For HTTP/2 — via GC (grpcclient.manager) — this architecture pools RPCs: NH looks up GetClient(ctx, address), and RPCs are no longer closed, they're released. As a result, this design keeps TIME_WAIT and the TCP 3-way handshake under control, at an acceptable level.

### 3. Load balancer

Like the problem above — the previous server locked onto one address, which overloaded it.

So, yup — load balancer: one straightforward path. One more thing: add a request time budget, starting at NC and counting through NH — GC sends the request within the deadline.

## III. Deployment

Deployment - bringing gateway into production

in this deployment - as a very-beginer i go for some mature update plan from GitHub & Netfliex’s tech blog.

Thus here is what happened 

### 1. release scope has covered 5 prs

1. reuse gRPC & time counting
2. snapshot & double-check etcd & load balancer
3. release for scope
4. chat & user retry
5. agent routing bug fix

### 2. pre-production validation

Here are three dimensions thatI test 

- Functional Testing: I review the funtion’s definition & blocks for file changed
- Performance Testing: based current code to verify the behavior
- Failure Injection: simu the internet blocks, the pause, loss for internet issue & the server collapse

#### Performance

| indi                   | original | #30    |        |
| ---------------------- | -------- | ------ | ------ |
| new tcp conn           | 45       | 0      | 45     |
| etcd range             | 90       | 90     | 90     |
| profile p99            | 6.46ms   | 4.81ms | 3.70ms |
| Allocation for address | 36/0     | 36/0   | 18/18  |

#### Parameter (made a 5-stage experiment)

| snapshot refresh interval | 10s                     |
| ------------------------- | ----------------------- |
| max stale duration        | 60s                     |
| health check interval     | 3s                      |
| health check timeout      | 1s                      |
| regi lease ttl            | 30s                     |
| load balancing            | round robin per service |

#### based this parameter final test

- 9rps continuing for 30min, totally 16200 times requests, 0 error!
- 21 rps for surviving test - 15120 times request 0 error
- force stop 117 times request for chat has twice http 500

ehh, frankly i don want to admit the 2 times but still - be honest to possible reader - 

without stress test

### 3. Why there is pr (5) agent route fix

before the formal deployment - i check the same chat gateway & env to test this version & previous version - they both respond http 200

which means that though the http status code, response time, health check are both verified the user still met some unexpected error

thus to fix the route -

I further check the 

- http response status
- the real route point
- the api usage
- the sol check log

### 4. arifact management: freezing the release candidate

one of the primary challenges in the real-life production deployment is ensuring consistnecy between the version that has been tested and the version that is actually deployed. 

To maintain tracebility throughout the release process, I recorded three identifiers for each component:

- Git commit SHA
- Container image digest
- Configuration SHA-256

since the final compatibility (5) exclusively modefied chat service, I retained the previously validated gateway and user service images and rebuilt only the affected component.

- API gateway
- user service
- chat service

the resulting deployment artifacts were pack into somewhere that i want tell in this blog.

this approach allowed each production component to remain independently traceble to its source revision, validated image, and tunime configuration.

### 5. rollback rehearsal

before introducing any changes to production, i wanted to establish how quickly teh sys could recover if my production goes to hell

the upgrade involved three application services, a PostgreSQL schema migration, and changes to the Nginx reverse proxy, reverting a Git commit alone would have been insufficient to restore teh previous opertional version

i extracted the exact container images running in production and restore them inside and isolated docker env to rehearse the complete rollback procedure

#### what i do

gateway running-restore previous gateway-validate Nginx Upstream-validate and reload Nginx-verfiy mixed-version compatibility-restore previous user & chat service-verify profile, chat and history-redeploy gateway-verify original message IDs and receipts

#### result

- profile recovery after gateway rollback:2.4s
- profile recovery after full rollback:4.9s
- chat recovery after full rollback:5.7s

- ✓ Nginx master process preserved
- ✓ existing message receipts preserved
- ✓ original message IDs recovered afer deployment

### 6. Production cutover

with the release artifacts validated and the rollback procedure rehearsed, i initated the production deployment during a low-traffic window.

give the existing infra and its single-gateway topology, I adopted a controlled maintenance-window deployment. The existing mini program & admin frontend remained unchaned throughout the process

#### sequence for deployment

confirm low-traffic-preserve previous images and configurations-back up and validate postgresql-exe incremental database migration-verify chat service database permissions-deploy user and chat services-deploy api gateway-validate Nginx configuration and upstream-reload Nginx-perform health and endpoint checks-validation passed-retain new release & observe-exe rehearsed rollback- yeah!!!!!!!!!!!

#### database 1st

the incremental database migration was exe before deploying the updated chat service

the ensured that the message receipt and the corresponding database permissions were available when the new application started

the migration was also verified using the application;s actual database role, since a successful migration under anadmin account might bot able to gurantee that this application is usable

#### backend service

the updated user and chat service introduced auto lease recovery and instance-level health checks

deploying these service first ensured that the new gateway could discover an evaluate backend instances correctly once its health-based routing mechanism became active

this ordering also reduced the risk of .tmp excluding healthy legacy service during translation

#### gateway before Nginx reload

recreating a container can change network address. With a statically configured upstream, existing Nginx workers may continure forwarding requests to an obsolete address

after replacing the gateway, i there fore validated the upstream configuration and reloaded Nginx while preserving its master process

this behavior had already been examined during the rollback session

also do some in-flight requests 

### 7. post-deployment veri

the cutover took approx. 11s

#### final deployment status

- api gateway healthy
- user service healthy
- chat service healthy
- postgresql migration healthy
- database permission veri
- .tmp account-based routing remove
- testing container stopped
- frontend unchange

## Conclusion

throughout this upgrade, i feel like im linus

ehh - however, every vibe coder might think like that

but still this experience is really precious for me cuz i m making a demo into real-life production archi
