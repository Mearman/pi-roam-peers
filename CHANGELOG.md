## [0.1.0]

### Added

- Added Linked Pis for Pi Roam 1.12. Project administrators can form a one-way link with a single-use code, set its limits and expiry, and end it from either server.
- Projects and their agents can hand over work, send follow-ups, read replies and stop tasks. The receiver runs each task in a dedicated session and keeps a record of what it accepted across restarts.
- Linked servers authenticate and encrypt requests end to end. The caller retries interrupted exchanges and shows when a result could no longer be confirmed.
- A server that starts from an older copy of its store, after a restore or a lost commit, ends its links and tells the owners, so a revoked link never works again.
- Owners can opt in to local discovery. Administrators can look up addresses from the local network, a Tailscale network or Radius, or enter an address directly.
