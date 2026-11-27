# Local road routing

The optional OSRM service calculates street-following routes on OpenStreetMap data without a paid Google API. Leaflet remains the map renderer. The application's routing provider is selected on the backend, so provider credentials and route calculation do not belong in the browser.

This setup uses the standard OSRM **car** profile. It does not certify that a van or truck can enter a road, a ZTL, a bridge or a loading entrance. Vehicle requirements remain to be established. Durations exclude live traffic, and ferry waiting times and timetables require separate review.

## Prepare Italy

Docker must already be running. Merge `docker/road-routing.compose.yaml` with the application's existing Compose configuration. It adds persistent raw-source and prepared-graph volumes, isolated filtering and preparation jobs, and the local OSRM service. The application database and source configuration are unchanged.

The image is pinned to OSRM v26.4.0 and its registry digest. The preparation job uses two threads, a 6 GiB RAM limit and a 22 GiB RAM-plus-swap limit. The VM therefore needs sufficient swap backing as well as free disk space; the container limit does not provision it. Large allocator pages are disabled and unused allocator pages are purged immediately during preparation. The read-only runtime memory-maps the prepared files and is limited to 2 GiB. These are resource bounds, not promises about preparation time or throughput. Preparation must finish successfully before starting the routing service. Do not replace graph files while the service is reading them.

The original 6 GiB RAM plus 2 GiB swap bound was insufficient for both direct preparation and the filtered input's edge-expansion peak. An offline Osmium Tool job first filters road-relevant objects across the whole country into a separate persistent volume. It retains highways, route-tagged ways, ferries/shuttle trains, restriction keys and maneuver relations, together with their referenced objects and all tags. It does not use `--omit-referenced` or `--remove-tags`. `osmium check-refs` verified 67,922,418 retained nodes, 6,926,986 ways and zero missing way-node references for the dated source. The raw extract remains intact. The filter was checked against stock OSRM v26.4.0 car-profile and relation-parser source; road-access suitability still needs fleet-specific validation.

For the development verification two task-owned 8 GiB swap files were activated temporarily inside the already-running Docker Desktop WSL VM, without restarting Docker or changing persistent WSL settings. After successful preparation both files were deactivated and removed, together with their empty helper directory. The original 2 GiB VM swap device was preserved. The normal routing service does not require those preparation helpers. On another machine, arrange adequate VM memory/swap before starting preparation or prepare the graph on a machine with sufficient capacity.

### Verified local preparation on 18 November 2026

The whole-Italy filter and standard car-profile preparation completed with exit code 0. The extract, partition and customize job ran from `15:14:19.819 UTC` to `16:20:37.842 UTC`, taking approximately 66 minutes 18 seconds. Its RAM limit was 6 GiB and the maximum observed swap use was 8.12 GiB.

| Measurement | Observed result |
| --- | --- |
| Filtered source | 661,367,570 bytes, approximately 630.7 MiB |
| Retained input | 67,922,418 nodes and 6,926,986 ways |
| Prepared graph files | 26 files, 5,343,415,812 bytes |
| Data directory including filtered source | 6,004,787,478 apparent bytes |
| Native OSRM data timestamp | `2026-11-17T21:24:30Z` |
| Runtime bounds | 2 GiB RAM, 2 CPUs and 128 PIDs, using `--mmap` |

The native timestamp comes from the source PBF header preserved by the filter. `--data_version osmosis` selects that header in OSRM. The backend's dated `ROAD_ROUTING_DATA_VERSION` is a separate application cache and provenance label.

Nine functional checks across Italy, including a 32-waypoint request, passed against the prepared runtime. These checks establish local feasibility for those requests. They do not establish road acceptance for the actual fleet, live-traffic estimates, or capacity for 50 concurrent crews. Field acceptance and representative load testing remain outstanding.

For the existing customer-development stack, run from the backend directory in PowerShell. The private base Compose file stays outside version control.

```powershell
$roadCompose = @('--project-directory', '.', '--project-name', 'delivery-odoo-customerdev',
  '--file', '.local/odoo-integration/delivery-odoo-customerdev/compose.yaml',
  '--file', '.local/odoo-integration/delivery-odoo-customerdev/geocoding.compose.yaml',
  '--file', 'docker/road-routing.compose.yaml')
docker compose @roadCompose config --quiet
```

Download the intended dated Italy extract from [Geofabrik](https://download.geofabrik.de/europe/italy.html) and verify its published checksum. Record the file name, checksum and OSM data date in the private run manifest. The source PBF size does not indicate peak RAM or prepared graph size. Downloading data does not activate an external routing provider.

For a fresh graph, create the filtering container first so Compose creates both dedicated volumes with its project ownership labels, then initialize ownership of the output volume. Both preparation jobs run as UID/GID 65534, with a read-only container filesystem. The one-time ownership command below changes only the volume's root directory, not existing graph files. Both ownership inspections must report `delivery-odoo-customerdev` before the import and ownership command are run. Copy the verified source file into the raw-data volume using its actual absolute path. The short-lived source container is only a handle for that copy.

```powershell
docker compose @roadCompose --profile road-prepare build osrm-filter
docker compose @roadCompose --profile road-prepare create --no-deps osrm-filter
docker volume inspect --format '{{index .Labels "com.docker.compose.project"}}' delivery-odoo-customerdev_road-data
docker volume inspect --format '{{index .Labels "com.docker.compose.project"}}' delivery-odoo-customerdev_road-routing-data
docker run --name delivery-road-data-import --network none --mount type=volume,source=delivery-odoo-customerdev_road-data,target=/data ghcr.io/project-osrm/osrm-backend:v26.4.0 true
docker cp 'C:/absolute/path/italy.osm.pbf' 'delivery-road-data-import:/data/italy.osm.pbf'
docker run --rm --network none --read-only --cap-drop ALL --cap-add CHOWN --security-opt no-new-privileges --mount type=volume,source=delivery-odoo-customerdev_road-routing-data,target=/data ghcr.io/project-osrm/osrm-backend:v26.4.0@sha256:d01fa0c7b74cea5ef89565222840e66c7359e0db1d8a2ff59eb62dec1dc6858e sh -ec 'chown 65534:65534 /data'
docker compose @roadCompose --profile road-prepare up --no-deps --abort-on-container-exit --exit-code-from osrm-filter osrm-filter
docker compose @roadCompose --profile road-prepare up --no-deps --abort-on-container-exit --exit-code-from osrm-prepare osrm-prepare
```

Confirm that preparation exited successfully. Then start the road service and check health before rebuilding/recreating only the application backend with the same Compose overlays.

```powershell
docker compose @roadCompose up --detach --no-deps --wait --wait-timeout 120 osrm
docker compose @roadCompose exec -T osrm wget -q -O - 'http://127.0.0.1:5000/route/v1/driving/15.0834923,37.5154798;15.0843868,37.5025956?overview=full&steps=true'
```

OSRM has no published host port. The backend reaches `http://osrm:5000` only through the application's existing internal Compose network. The command above checks a public Catania sample from inside the routing container. Browsers use the authorized application API. The data volume survives container replacement. Never run `down --volumes`, volume pruning or a database reset for a road-routing update.

For later application restarts, pass `-RoadRouting` to `scripts/docker-odoo-start.ps1` together with the existing project and geocoding settings. This reuses the prepared graph, checks the road service before replacing the backend, and keeps the routing overlay enabled. It does not download or rebuild map data. Omitting that switch selects the original application configuration.

## Backend settings

The overlay sets `ROAD_ROUTING_PROVIDER=osrm`, `OSRM_BASE_URL=http://osrm:5000`, `ROAD_ROUTING_MAX_SNAP_METERS=500` and a dated `ROAD_ROUTING_DATA_VERSION`. Change the data-version value whenever the graph or profile changes. Keep Google disabled unless separately authorized. Consult the routing module's runtime validation for accepted settings.

The calculation must preserve the supplied visit order and include the return leg. Missing points, an unroutable leg, a provider limit or a point that snaps too far from a road must remain explicit. A schematic fallback is never a successful road result. Approved manual travel durations retain their own source and must not be silently relabelled as OSRM durations.

Newly approved road calculations travel with the publication/amendment snapshot. Legacy routes can derive a bounded cached map result from their eligible point contexts without changing execution facts. A changed order or point context must not reuse stale road geometry. Opening Crew must not change the next-stop destination merely because another map pin is inspected.

## Public DEMO destination points

For an explicitly authorised demonstration, a saved destination can carry a bounded `demoLabel` beginning with `DEMO · `. Such points remain usable for map geometry but project `pointSource=public_demo` and `entranceConfirmed=false`. Backoffice and Crew display the label instead of calling the point a confirmed customer entrance. They retain the original source address. A point is shared by source instance, customer and address key, so another Picking for the same address reuses its DEMO provenance.

The entrance API retains its existing version/address guards. Omitting `demoLabel` preserves an existing label; explicit null intentionally removes DEMO provenance during a reviewed save. Reset requires the current version, address and a reason. The audit consumes a revision, and subsequent recreation receives a higher revision, preventing stale pre-reset updates. Publication and execution facts must not be rewritten to place a marker. For a departed legacy route without frozen ready geometry, read projection may calculate the new map; an already frozen road calculation follows the existing stale-input rules.

## Google later

Keep the map, route execution and selected-stop interactions independent of the provider. The existing Google adapter remains available for a separately authorized switch. Review its waypoint limits, billing, applicable display/storage terms and traffic behavior when enabling it. Automatic fleet optimization and turn-by-turn guidance inside Crew are separate features.

## Attribution and service policy

Show OpenStreetMap attribution and the actual road-calculation source. Follow the [OSM tile policy](https://operations.osmfoundation.org/policies/tiles/) for the basemap. The [OSRM public demo](https://github.com/Project-OSRM/osrm-backend/wiki/Demo-server) is restricted and has no uptime guarantee. It is not the application's default endpoint. This stack runs its own engine and does not send customer route points to that demo.

Sources: [OSRM setup](https://github.com/Project-OSRM/osrm-backend), [Route API](https://project-osrm.org/docs/v26.4.0/http#route-service), [OpenStreetMap licence](https://www.openstreetmap.org/copyright).
