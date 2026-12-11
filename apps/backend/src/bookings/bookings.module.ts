import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BookingsController } from './bookings.controller';
import { ProviderBookingsController } from './provider-bookings.controller';
import { BookingsService } from './bookings.service';
import { AppointmentSchedulerService } from './appointment-scheduler.service';
import { Booking } from '../entities/booking.entity';
import { BookingDailyCounter } from '../entities/booking-daily-counter.entity';
import { Service } from '../entities/service.entity';
import { Provider } from '../entities/provider.entity';
import { AvailabilitySchedule } from '../entities/availability-schedule.entity';
import { TimeBlock } from '../entities/time-block.entity';
import { User } from '../entities/user.entity';
import { Address } from '../entities/address.entity';
import { NotificationsModule } from '../notifications/notifications.module';
import { AuthorizationModule } from '../authorization/authorization.module';
import { ProvidersModule } from '../providers/providers.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Booking,
      BookingDailyCounter,
      Service,
      Provider,
      AvailabilitySchedule,
      TimeBlock,
      User,
      Address,
    ]),
    NotificationsModule,
    AuthorizationModule,
    ProvidersModule,
  ],
  controllers: [BookingsController, ProviderBookingsController],
  providers: [BookingsService, AppointmentSchedulerService],
  exports: [BookingsService],
})
export class BookingsModule {}
