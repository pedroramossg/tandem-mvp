import { POST as publicPost } from "@/app/api/diet/logs/route";
import { withApolloService } from "@/lib/security/apollo-service";

export const POST = withApolloService(publicPost);
