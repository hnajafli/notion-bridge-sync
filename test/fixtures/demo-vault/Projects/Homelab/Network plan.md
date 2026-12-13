# Network plan

| VLAN | Subnet | Purpose |
| --- | --- | --- |
| 10 | `10.0.10.0/24` | Servers |
| 20 | `10.0.20.0/24` | Laptops and phones |
| 30 | `10.0.30.0/24` | IoT (no internet) |

Usable hosts in a subnet with prefix $n$:

$$
\text{hosts} = 2^{32 - n} - 2
$$

> [!info] DNS
> Every VLAN uses `pi-01` as its resolver. See [[Homelab]].
