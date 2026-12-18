import { POST as publicPost } from "@/app/api/water/logs/route";
import { withApolloService } from "@/lib/security/apollo-service";

export const POST = withApolloService(publicPost);
