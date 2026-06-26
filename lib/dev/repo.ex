defmodule Dev.Repo do
  use Ecto.Repo,
    otp_app: :dev,
    adapter: Ecto.Adapters.Postgres
end
