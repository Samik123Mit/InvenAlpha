from dataclasses import dataclass, field, asdict


@dataclass
class SimConfig:
    seed: int = 7
    history_years: int = 3
    hotels_per_dest: int = 4
    flights_per_route: int = 2
    plan_weeks: int = 4
    plan_start_week: int = 49


@dataclass
class DeskConfig:
    budget: float = 3.0e8
    lam: float = 0.5
    alpha: float = 0.95
    n_scenarios: int = 300
    dest_cap_frac: float = 0.25
    type_cap_frac: float = 0.75
    cvar_limit: float | None = None
    min_markup: float = 0.05
    stress_weight: float = 0.0
    seed: int = 11

    def to_dict(self):
        return asdict(self)


@dataclass
class Settings:
    sim: SimConfig = field(default_factory=SimConfig)
    desk: DeskConfig = field(default_factory=DeskConfig)
    run_dir: str = "runs"
