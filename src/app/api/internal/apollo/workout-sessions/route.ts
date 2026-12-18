import { POST as publicPost } from "@/app/api/workouts/sessions/route";
import { withApolloService } from "@/lib/security/apollo-service";

export const POST = withApolloService(publicPost);
