import { Switchfrog } from "@switchfrog/server";

export default {
  async fetch(request: Request, { API_URL }: { API_URL: string }): Promise<Response> {
    const client = new Switchfrog({ secretKey: "sf_sk_fixture", apiUrl: API_URL });
    return Response.json(await client.verifyIdentity(request, { userId: "fixture-user" }));
  },
};
