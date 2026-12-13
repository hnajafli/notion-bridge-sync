# Kubernetes upgrade

> [!warning] Before you start
> Take an etcd snapshot. Upgrade **one minor version at a time**.

## Steps

1. Drain the node
2. Upgrade `kubeadm`, then the control plane
3. Upgrade `kubelet` and uncordon the node

```bash
kubectl drain node-1 --ignore-daemonsets --delete-emptydir-data
kubeadm upgrade apply v1.35.0
kubectl uncordon node-1
```

> [!note]+ Rollback plan
> Restore the etcd snapshot and reinstall the previous `kubelet` package.

> [!quote|bg-purple]
> Slow is smooth, smooth is fast.

```mermaid
flowchart LR
  A[Drain] --> B[Upgrade] --> C[Uncordon]
```
