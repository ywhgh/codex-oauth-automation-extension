from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from .cdp import CdpEndpoint, TargetInfo, discover_endpoint, discover_endpoints, list_targets


@dataclass(slots=True)
class AdsPowerStatus:
    profile_id: str | None
    endpoint: CdpEndpoint

    def as_dict(self) -> dict[str, Any]:
        data = self.endpoint.safe_dict()
        data["profile_id"] = self.profile_id
        return data


class AdsPowerDiscovery:
    """Small adapter around the local SunBrowser CDP endpoint."""

    def discover(self, profile_id: str | None = None, cdp_port: int | None = None) -> CdpEndpoint:
        return discover_endpoint(profile_id, cdp_port)

    def list(self, profile_id: str | None = None, cdp_port: int | None = None) -> list[CdpEndpoint]:
        return discover_endpoints(profile_id, cdp_port)

    def status(self, profile_id: str | None = None, cdp_port: int | None = None) -> AdsPowerStatus:
        return AdsPowerStatus(profile_id=profile_id, endpoint=self.discover(profile_id, cdp_port))

    @staticmethod
    def targets(endpoint: CdpEndpoint) -> list[TargetInfo]:
        return list_targets(endpoint.port)
