---
tags: [project, homelab]
status: active
---
# Homelab

> [!tip] Goal
> Move every service to the new cluster before **January** and keep ==zero downtime==.

%% col-start %%
%% col-break:50 %%
### Done
- [x] Order the new mini PCs
- [x] Update the BIOS
- [x] Install Proxmox on both nodes

%% col-break:50 %%
### Next
- [ ] Migrate the DNS server
- [ ] Move backups to the NAS
- [ ] Write the runbook
%% col-end %%

| Service | Host | Status |
| --- | --- | --- |
| DNS | `pi-01` | <span class="ptb" style="background:#dbeddb">Running</span> |
| Git | `nuc-02` | <span class="ptb" style="background:#fdecc8">Migrating</span> |
| Backups | `nas` | <span class="ptb" style="background:#ffe2dd">Blocked</span> |

> [!question]- Why Proxmox and not plain Docker?
> Snapshots before every upgrade, and live migration between the two nodes.

See also [[Kubernetes upgrade]] and [[Network plan]].
